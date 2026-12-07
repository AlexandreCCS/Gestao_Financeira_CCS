/* =====================================================================================================================
   [02/12/2026 - Alexandre Carvalho] GESTOR FINANCEIRO - CHEQUES NO GESTOR (Quality OCPDB493) - FASE 4: DEPOSITO EM CONTA PROPRIA.
   Hoje o deposito do cheque no banco NAO e registrado em lugar nenhum (a conta 1100 so perde cheque pela 705/repasse). Esta fase cria o
   LOTE DE DEPOSITO no Gestor: cheques escolhidos + conta bancaria + data. O cheque fica marcado (CCS_TB_GFIN_CHQ_EXT.LOTE_IN_CODIGO) e a
   coluna "Ocorrencia" da tela do Mega (CHEQR_ST_STATUS) ganha o texto "DEPOSITADO LOTE n EM dd/mm/yy - GESTOR | <texto anterior>".
   MODO (param CHQ_DEP_MODO): 0 = so registro no Gestor (padrao; nada de movimento no Mega, saldos do cheque intactos, totalmente
   reversivel pelo "Desfazer"); 1 = reservado para gerar o movimento no Mega (acao 978 "Cheque Depositado" ou transferencia 1100 -> banco)
   DEPOIS da decisao 2 do plano (modelo contabil) - hoje a linha "DEP CHEQUE" do extrato baixa titulos da org 10 no Baixar e Conciliar
   (processo confirmado em 26/11) e isso nao pode ser quebrado.
   Regras: so cheque status B com saldo a pagar > 0 (na carteira), mesma org, fora de lote ativo; Data Pre depois da data do deposito so
   com confirmacao explicita (P_CONFIRMA_PRE = 'S'). Desfazer: lote ativo cujos cheques continuam B e no lote.
   SO ASCII. Blocos separados por "/". ROLLBACK: DROP das procs CCS_P_GFIN_CHQ_DEPOSITO / _DEP_DESFAZ, DROP TABLE _LOTE_ITEM, _LOTE,
   sequences; DELETE CHQ_DEP_% de CCS_TB_GFIN_PARAM.
   ===================================================================================================================== */
BEGIN
  MERGE INTO MEGA.CCS_TB_GFIN_PARAM P USING (
    SELECT 'CHQ_DEP_MODO' K, 0 V, 'Cheques: deposito em conta propria. 0 = so registro no Gestor; 1 = gera movimento no Mega (apos decisao contabil)' D FROM DUAL
  ) X ON (P.PARAM_ST_CHAVE = X.K)
  WHEN NOT MATCHED THEN INSERT (PARAM_ST_CHAVE, PARAM_RE_VALOR, PARAM_ST_DESCRICAO, PARAM_DT_ALTERACAO, PARAM_ST_USU) VALUES (X.K, X.V, X.D, SYSDATE, 'CCS 02/12/2026');
  COMMIT;
END;
/
CREATE TABLE MEGA.CCS_TB_GFIN_CHQ_LOTE (
  LOTE_IN_CODIGO       NUMBER        NOT NULL,
  ORG_IN_CODIGO        NUMBER        NOT NULL,
  FIL_IN_CODIGO        NUMBER        NOT NULL,
  CTA_AGN_IN_CODIGO    NUMBER        NOT NULL,
  LOTE_DT_DEPOSITO     DATE          NOT NULL,
  LOTE_IN_QTDE         NUMBER        DEFAULT 0 NOT NULL,
  LOTE_RE_VALOR        NUMBER        DEFAULT 0 NOT NULL,
  LOTE_CH_STATUS       CHAR(1)       DEFAULT 'A' NOT NULL,
  LOTE_ST_OBS          VARCHAR2(400),
  LOG_IN_CODIGO        NUMBER,
  ACAOM_IN_SEQUENCIA   NUMBER,
  USU_IN_CODIGO        NUMBER,
  USU_ST_LOGIN         VARCHAR2(60),
  LOTE_DT_INCLUSAO     DATE          DEFAULT SYSDATE NOT NULL,
  DES_USU_IN_CODIGO    NUMBER,
  DES_USU_ST_LOGIN     VARCHAR2(60),
  DES_DT               DATE,
  DES_ST_MOTIVO        VARCHAR2(400),
  CONSTRAINT CCS_PK_GFIN_CHQ_LOTE PRIMARY KEY (LOTE_IN_CODIGO),
  CONSTRAINT CCS_CK_GFIN_CHQ_LOTE_ST CHECK (LOTE_CH_STATUS IN ('A', 'D'))
)
/
COMMENT ON TABLE MEGA.CCS_TB_GFIN_CHQ_LOTE IS 'Gestor Financeiro - lotes de deposito de cheques em conta propria (A ativo / D desfeito)'
/
CREATE TABLE MEGA.CCS_TB_GFIN_CHQ_LOTE_ITEM (
  LTI_IN_CODIGO        NUMBER        NOT NULL,
  LOTE_IN_CODIGO       NUMBER        NOT NULL,
  CUS_IN_SEQUENCIA     NUMBER        NOT NULL,
  LTI_RE_VALOR         NUMBER        NOT NULL,
  LTI_DT_PRE           DATE,
  LTI_ST_STATUS_ANT    VARCHAR2(100),
  CONSTRAINT CCS_PK_GFIN_CHQ_LOTE_ITEM PRIMARY KEY (LTI_IN_CODIGO),
  CONSTRAINT CCS_UK_GFIN_CHQ_LOTE_ITEM UNIQUE (LOTE_IN_CODIGO, CUS_IN_SEQUENCIA)
)
/
CREATE INDEX MEGA.CCS_IX_GFIN_CHQ_LOTE_ITEM_SEQ ON MEGA.CCS_TB_GFIN_CHQ_LOTE_ITEM (CUS_IN_SEQUENCIA)
/
CREATE SEQUENCE MEGA.CCS_SEQ_GFIN_CHQ_LOTE START WITH 1 INCREMENT BY 1 NOCACHE
/
CREATE SEQUENCE MEGA.CCS_SEQ_GFIN_CHQ_LOTE_ITEM START WITH 1 INCREMENT BY 1 NOCACHE
/
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_CHQ_DEPOSITO (
    P_TOKEN        IN VARCHAR2,
    P_ORG          IN NUMBER,
    P_FIL          IN NUMBER,
    P_CTA          IN NUMBER,
    P_DATA         IN DATE,
    P_SEQS         IN VARCHAR2,
    P_CONFIRMA_PRE IN VARCHAR2,
    P_OBS          IN VARCHAR2,
    P_USU          IN NUMBER,
    P_LOGIN        IN VARCHAR2,
    P_SIMULAR      IN VARCHAR2 DEFAULT 'N'
) IS
    /* [02/12/2026 - Alexandre Carvalho] Monta o lote de deposito. P_SEQS = 'seq,seq,...' (ate 200). Resultado no log (token): B / S / X;
       LOTE_IN_CODIGO no log. Modo 1 (movimento no Mega) ainda nao construido: recusa se CHQ_DEP_MODO <> 0. */
    W_LOG NUMBER; W_ST CHAR(1); W_MSG VARCHAR2(1500); W_LOTE NUMBER; W_MODO NUMBER := 0;
    W_I NUMBER := 1; W_SEQ NUMBER; W_N NUMBER := 0; W_TOT NUMBER := 0; W_PRE_FUT VARCHAR2(600);
    C MEGA.CUS_FIN_CHEQUESCRE%ROWTYPE; W_LOTE_ATIVO NUMBER; W_NOME VARCHAR2(80); W_DATA DATE := NVL(TRUNC(P_DATA), TRUNC(SYSDATE));
    W_USU_MEGA NUMBER := CASE WHEN P_USU BETWEEN 1 AND 999 THEN P_USU END;
BEGIN
    MEGA.CCS_P_GFIN_CHQ_LOGA(P_TOKEN, 'DEPOSITO', NULL, P_ORG, P_FIL, NULL, 'cta=' || P_CTA || ' data=' || TO_CHAR(W_DATA, 'DD/MM/YYYY') || ' seqs=' || SUBSTR(P_SEQS, 1, 1800), P_USU, P_LOGIN, W_LOG);
    SAVEPOINT SP_GFIN_CHQ_DEP;
    BEGIN
        BEGIN SELECT PARAM_RE_VALOR INTO W_MODO FROM MEGA.CCS_TB_GFIN_PARAM WHERE PARAM_ST_CHAVE = 'CHQ_DEP_MODO'; EXCEPTION WHEN NO_DATA_FOUND THEN W_MODO := 0; END;
        IF W_MODO <> 0 THEN RAISE_APPLICATION_ERROR(-20100, 'CHQ_DEP_MODO = ' || W_MODO || ' ainda nao esta implementado (movimento no Mega depende da decisao contabil).'); END IF;
        IF P_CTA IS NULL OR P_ORG IS NULL OR P_FIL IS NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Informe organizacao, filial e conta bancaria.'); END IF;
        SELECT COUNT(*) INTO W_N FROM MEGA.CCS_TB_GFIN_BXC_CONTA K WHERE K.AGN_IN_CODIGO = P_CTA AND K.CTA_CH_ATIVA = 'S';
        IF W_N = 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Conta bancaria ' || P_CTA || ' nao esta entre as contas ativas do Gestor (Baixas/Conciliacao > Configurar).'); END IF;
        IF W_DATA > TRUNC(SYSDATE) THEN RAISE_APPLICATION_ERROR(-20100, 'Data do deposito nao pode ser futura.'); END IF;
        SELECT MEGA.CCS_SEQ_GFIN_CHQ_LOTE.NEXTVAL INTO W_LOTE FROM DUAL;
        W_N := 0;
        LOOP
            W_SEQ := TO_NUMBER(REGEXP_SUBSTR(P_SEQS, '[^,;]+', 1, W_I));
            EXIT WHEN W_SEQ IS NULL;
            W_I := W_I + 1; W_N := W_N + 1;
            IF W_N > 200 THEN RAISE_APPLICATION_ERROR(-20100, 'No maximo 200 cheques por lote.'); END IF;
            BEGIN
                SELECT * INTO C FROM MEGA.CUS_FIN_CHEQUESCRE WHERE CUS_IN_SEQUENCIA = W_SEQ FOR UPDATE;
            EXCEPTION WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || W_SEQ || ' nao encontrado.');
            END;
            IF C.ORG_IN_CODIGO <> P_ORG THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || TRIM(C.CHEQR_IN_NUMEROCHEQUE) || ' e da organizacao ' || C.ORG_IN_CODIGO || '.'); END IF;
            IF C.CHEQR_CH_STATUS <> 'B' THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || TRIM(C.CHEQR_IN_NUMEROCHEQUE) || ' esta devolvido (status D).'); END IF;
            IF NVL(C.CHEQR_RE_SALDOPAG, 0) <= 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || TRIM(C.CHEQR_IN_NUMEROCHEQUE) || ' ja foi repassado (sem saldo a pagar): nao esta na carteira.'); END IF;
            SELECT MAX(E.LOTE_IN_CODIGO) INTO W_LOTE_ATIVO FROM MEGA.CCS_TB_GFIN_CHQ_EXT E WHERE E.CUS_IN_SEQUENCIA = W_SEQ;
            IF W_LOTE_ATIVO IS NOT NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || TRIM(C.CHEQR_IN_NUMEROCHEQUE) || ' ja esta no lote de deposito ' || W_LOTE_ATIVO || '.'); END IF;
            IF NVL(C.CHEQR_DT_DATAPRE, C.CHEQR_DT_DATA) > W_DATA THEN
                W_PRE_FUT := SUBSTR(W_PRE_FUT || CASE WHEN W_PRE_FUT IS NOT NULL THEN ', ' END || TRIM(C.CHEQR_IN_NUMEROCHEQUE) || ' (' || TO_CHAR(C.CHEQR_DT_DATAPRE, 'DD/MM') || ')', 1, 600);
            END IF;
            INSERT INTO MEGA.CCS_TB_GFIN_CHQ_LOTE_ITEM (LTI_IN_CODIGO, LOTE_IN_CODIGO, CUS_IN_SEQUENCIA, LTI_RE_VALOR, LTI_DT_PRE, LTI_ST_STATUS_ANT)
            VALUES (MEGA.CCS_SEQ_GFIN_CHQ_LOTE_ITEM.NEXTVAL, W_LOTE, W_SEQ, NVL(C.CHEQR_RE_SALDOPAG, 0), C.CHEQR_DT_DATAPRE, SUBSTR(C.CHEQR_ST_STATUS, 1, 100));
            W_TOT := W_TOT + NVL(C.CHEQR_RE_SALDOPAG, 0);
            MERGE INTO MEGA.CCS_TB_GFIN_CHQ_EXT E USING (SELECT W_SEQ S FROM DUAL) X ON (E.CUS_IN_SEQUENCIA = X.S)
            WHEN MATCHED THEN UPDATE SET E.LOTE_IN_CODIGO = W_LOTE, E.CHQ_IN_USU_ALT = P_USU, E.CHQ_ST_USU_ALT = SUBSTR(P_LOGIN, 1, 60), E.CHQ_DT_ALT = SYSDATE
            WHEN NOT MATCHED THEN INSERT (CUS_IN_SEQUENCIA, LOTE_IN_CODIGO, CHQ_IN_APRESENT, CHQ_IN_USU_INC, CHQ_ST_USU_INC, CHQ_DT_INC) VALUES (W_SEQ, W_LOTE, 1, P_USU, SUBSTR(P_LOGIN, 1, 60), SYSDATE);
            UPDATE MEGA.CUS_FIN_CHEQUESCRE
               SET CHEQR_ST_STATUS = SUBSTR('DEPOSITADO LOTE ' || W_LOTE || ' EM ' || TO_CHAR(W_DATA, 'DD/MM/YY') || ' - GESTOR' || CASE WHEN TRIM(CHEQR_ST_STATUS) IS NOT NULL THEN ' | ' || TRIM(CHEQR_ST_STATUS) END, 1, 100),
                   CHEQR_IN_ALTERACAO = NVL(W_USU_MEGA, CHEQR_IN_ALTERACAO), CHEQR_DT_ALTERACAO = SYSDATE
             WHERE CUS_IN_SEQUENCIA = W_SEQ;
        END LOOP;
        IF W_N = 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Nenhum cheque informado.'); END IF;
        IF W_PRE_FUT IS NOT NULL AND NVL(P_CONFIRMA_PRE, 'N') <> 'S' THEN
            RAISE_APPLICATION_ERROR(-20100, 'Cheque(s) com Data Pre depois do deposito: ' || W_PRE_FUT || '. Confirme o deposito antecipado.');
        END IF;
        SELECT SUBSTR(MAX(A.AGN_ST_NOME), 1, 80) INTO W_NOME FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1 AND A.AGN_IN_CODIGO = P_CTA;
        INSERT INTO MEGA.CCS_TB_GFIN_CHQ_LOTE (LOTE_IN_CODIGO, ORG_IN_CODIGO, FIL_IN_CODIGO, CTA_AGN_IN_CODIGO, LOTE_DT_DEPOSITO, LOTE_IN_QTDE, LOTE_RE_VALOR, LOTE_CH_STATUS, LOTE_ST_OBS, LOG_IN_CODIGO, USU_IN_CODIGO, USU_ST_LOGIN, LOTE_DT_INCLUSAO)
        VALUES (W_LOTE, P_ORG, P_FIL, P_CTA, W_DATA, W_N, W_TOT, 'A', SUBSTR(P_OBS, 1, 400), W_LOG, P_USU, SUBSTR(P_LOGIN, 1, 60), SYSDATE);
        UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOTE_IN_CODIGO = W_LOTE, LOG_RE_VALOR = W_TOT,
               LOG_ST_DETALHE = SUBSTR('lote ' || W_LOTE || ' conta ' || P_CTA || ' ' || W_NOME || ' em ' || TO_CHAR(W_DATA, 'DD/MM/YYYY') || ': ' || W_N || ' cheque(s) R$ ' || TO_CHAR(W_TOT, 'FM999G999G990D00') || CASE WHEN W_PRE_FUT IS NOT NULL THEN ' | pre-datados confirmados: ' || W_PRE_FUT END || ' | seqs=' || SUBSTR(P_SEQS, 1, 1200), 1, 2000)
         WHERE LOG_IN_CODIGO = W_LOG;
        IF NVL(P_SIMULAR, 'N') = 'S' THEN
            W_MSG := 'Simulacao sem erro: ' || W_N || ' cheque(s), R$ ' || TO_CHAR(W_TOT, 'FM999G999G990D00') || ' para a conta ' || P_CTA || ' ' || W_NOME || CASE WHEN W_PRE_FUT IS NOT NULL THEN ' (com pre-datados: ' || W_PRE_FUT || ')' END || '. Nada foi gravado.';
            ROLLBACK TO SP_GFIN_CHQ_DEP;
            W_ST := 'S'; W_LOTE := NULL;
        ELSE
            W_ST := 'B'; W_MSG := 'Lote ' || W_LOTE || ' gravado: ' || W_N || ' cheque(s), R$ ' || TO_CHAR(W_TOT, 'FM999G999G990D00') || ' para a conta ' || P_CTA || ' ' || W_NOME || '.';
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            W_MSG := SUBSTR(REGEXP_REPLACE(SQLERRM, '^ORA-2010[0-9]: ', ''), 1, 1500);
            ROLLBACK TO SP_GFIN_CHQ_DEP;
            W_ST := 'X'; W_LOTE := NULL;
    END;
    UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_CH_STATUS = W_ST, LOG_ST_MENSAGEM = W_MSG, LOTE_IN_CODIGO = W_LOTE WHERE LOG_IN_CODIGO = W_LOG;
    COMMIT;
END CCS_P_GFIN_CHQ_DEPOSITO;
/
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_CHQ_DEP_DESFAZ (
    P_TOKEN   IN VARCHAR2,
    P_LOTE    IN NUMBER,
    P_MOTIVO  IN VARCHAR2,
    P_USU     IN NUMBER,
    P_LOGIN   IN VARCHAR2
) IS
    /* [02/12/2026 - Alexandre Carvalho] Desfaz um lote ativo: cheques voltam para a carteira (EXT.LOTE_IN_CODIGO = NULL) e o texto da
       "Ocorrencia" do Mega volta ao que era. Recusa se algum cheque do lote ja nao esta B (devolvido) ou foi repassado depois. */
    W_LOG NUMBER; W_ST CHAR(1); W_MSG VARCHAR2(1500); L MEGA.CCS_TB_GFIN_CHQ_LOTE%ROWTYPE; W_N NUMBER := 0;
    W_USU_MEGA NUMBER := CASE WHEN P_USU BETWEEN 1 AND 999 THEN P_USU END;
BEGIN
    MEGA.CCS_P_GFIN_CHQ_LOGA(P_TOKEN, 'DESFAZ_DEP', NULL, NULL, NULL, NULL, 'lote=' || P_LOTE || ' motivo=' || SUBSTR(P_MOTIVO, 1, 400), P_USU, P_LOGIN, W_LOG);
    SAVEPOINT SP_GFIN_CHQ_DES;
    BEGIN
        IF TRIM(P_MOTIVO) IS NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Informe o motivo.'); END IF;
        BEGIN
            SELECT * INTO L FROM MEGA.CCS_TB_GFIN_CHQ_LOTE WHERE LOTE_IN_CODIGO = P_LOTE FOR UPDATE;
        EXCEPTION WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Lote ' || P_LOTE || ' nao encontrado.');
        END;
        IF L.LOTE_CH_STATUS <> 'A' THEN RAISE_APPLICATION_ERROR(-20100, 'Lote ' || P_LOTE || ' ja foi desfeito.'); END IF;
        IF L.ACAOM_IN_SEQUENCIA IS NOT NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Lote ' || P_LOTE || ' tem movimento no Mega (acao-movimento ' || L.ACAOM_IN_SEQUENCIA || '): estorne pelo Mega.'); END IF;
        FOR I IN (SELECT T.*, C.CHEQR_CH_STATUS ST, TRIM(C.CHEQR_IN_NUMEROCHEQUE) NUM, NVL(C.CHEQR_RE_SALDOPAG, 0) SP, E.LOTE_IN_CODIGO LOTE_EXT
                    FROM MEGA.CCS_TB_GFIN_CHQ_LOTE_ITEM T, MEGA.CUS_FIN_CHEQUESCRE C, MEGA.CCS_TB_GFIN_CHQ_EXT E
                   WHERE T.LOTE_IN_CODIGO = P_LOTE AND C.CUS_IN_SEQUENCIA = T.CUS_IN_SEQUENCIA AND E.CUS_IN_SEQUENCIA (+) = T.CUS_IN_SEQUENCIA) LOOP
            IF I.ST <> 'B' THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || I.NUM || ' esta devolvido: trate a devolucao em vez de desfazer o lote.'); END IF;
            IF I.SP < I.LTI_RE_VALOR - 0.005 THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || I.NUM || ' foi repassado depois do deposito: nao da para desfazer o lote.'); END IF;
            IF NVL(I.LOTE_EXT, -1) <> P_LOTE THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || I.NUM || ' nao esta mais neste lote.'); END IF;
            UPDATE MEGA.CCS_TB_GFIN_CHQ_EXT SET LOTE_IN_CODIGO = NULL, CHQ_IN_USU_ALT = P_USU, CHQ_ST_USU_ALT = SUBSTR(P_LOGIN, 1, 60), CHQ_DT_ALT = SYSDATE WHERE CUS_IN_SEQUENCIA = I.CUS_IN_SEQUENCIA;
            UPDATE MEGA.CUS_FIN_CHEQUESCRE SET CHEQR_ST_STATUS = I.LTI_ST_STATUS_ANT, CHEQR_IN_ALTERACAO = NVL(W_USU_MEGA, CHEQR_IN_ALTERACAO), CHEQR_DT_ALTERACAO = SYSDATE WHERE CUS_IN_SEQUENCIA = I.CUS_IN_SEQUENCIA;
            W_N := W_N + 1;
        END LOOP;
        UPDATE MEGA.CCS_TB_GFIN_CHQ_LOTE SET LOTE_CH_STATUS = 'D', DES_USU_IN_CODIGO = P_USU, DES_USU_ST_LOGIN = SUBSTR(P_LOGIN, 1, 60), DES_DT = SYSDATE, DES_ST_MOTIVO = SUBSTR(P_MOTIVO, 1, 400) WHERE LOTE_IN_CODIGO = P_LOTE;
        UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_CH_STATUS = 'E', EST_USU_IN_CODIGO = P_USU, EST_USU_ST_LOGIN = SUBSTR(P_LOGIN, 1, 60), EST_DT = SYSDATE WHERE LOG_IN_CODIGO = L.LOG_IN_CODIGO;
        W_ST := 'B'; W_MSG := 'Lote ' || P_LOTE || ' desfeito: ' || W_N || ' cheque(s) de volta para a carteira.';
    EXCEPTION
        WHEN OTHERS THEN
            W_MSG := SUBSTR(REGEXP_REPLACE(SQLERRM, '^ORA-2010[0-9]: ', ''), 1, 1500);
            ROLLBACK TO SP_GFIN_CHQ_DES;
            W_ST := 'X';
    END;
    UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_CH_STATUS = W_ST, LOG_ST_MENSAGEM = W_MSG, LOTE_IN_CODIGO = P_LOTE WHERE LOG_IN_CODIGO = W_LOG;
    COMMIT;
END CCS_P_GFIN_CHQ_DEP_DESFAZ;
/
