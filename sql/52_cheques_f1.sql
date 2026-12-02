/* =====================================================================================================================
   [02/12/2026 - Alexandre Carvalho] GESTOR FINANCEIRO - CHEQUES NO GESTOR (Quality OCPDB493) - FASE 1: CADASTRO E CONSULTA.
   Pedido do Alexandre (02/12): "comece a desenvolver e vamos colocar todos os topicos no ar no gestor financeiro da quality"
   (plano: agenda_30_11_a_06_12/Plano_Cheques_Gestor_Financeiro.docx, analise no diario 02/12 10:40).
   Principio: MESMAS TABELAS E ROTINAS DO MEGA. O cheque continua em MEGA.CUS_FIN_CHEQUESCRE (+ _OCO, _LOG, _IMP); os triggers do Mega
   (CCS_T_CTRL_CHEQ = saldos, conta 1100, data do dia, CUS_IN_SEQUENCIA MAX+1; CCS_T_CHQ_LOG_CAD/_DEL = log) continuam valendo.
   O que e novo fica em tabelas do Gestor ligadas por CUS_IN_SEQUENCIA (prefixo CCS_TB_GFIN_CHQ_*).
   Padrao do Gestor: wrapper com token + log + SAVEPOINT + P_SIMULAR (igual CCS_P_GFIN_BXC, sql/30). A API le o resultado pelo token.
   SO ASCII (sobe pelo gateway SOAP). Blocos separados por linha "/". Deploy: agenda_30_11_a_06_12/mm49d_51_gf_deploy_sql.mjs.
   ROLLBACK: DROP VIEW CCS_VW_GFIN_CHQ; DROP das procedures CCS_P_GFIN_CHQ_*; DROP TABLE CCS_TB_GFIN_CHQ_EXT / _LOG; DROP SEQUENCE
             CCS_SEQ_GFIN_CHQ_LOG; DELETE do modulo CHEQUES (CCS_TB_GFIN_PERM_USU + CCS_TB_GFIN_MODULO). Nada do Mega e alterado.
   ===================================================================================================================== */
BEGIN
  MERGE INTO MEGA.CCS_TB_GFIN_MODULO M
  USING (SELECT 'CHEQUES' COD FROM DUAL) X
     ON (M.MOD_ST_CODIGO = X.COD)
   WHEN NOT MATCHED THEN
        INSERT (MOD_ST_CODIGO, MOD_ST_NOME, MOD_IN_ORDEM, MOD_CH_ATIVO)
        VALUES ('CHEQUES', 'Cheques', 14, 'S');
  COMMIT;
END;
/
CREATE TABLE MEGA.CCS_TB_GFIN_CHQ_EXT (
  CUS_IN_SEQUENCIA     NUMBER        NOT NULL,
  CHQ_ST_CPFCNPJ       VARCHAR2(18),
  CHQ_DT_EMISSAO       DATE,
  CHQ_IN_APRESENT      NUMBER        DEFAULT 1 NOT NULL,
  CHQ_CH_DEVOL         CHAR(1),
  LOTE_IN_CODIGO       NUMBER,
  CHQ_ST_OBS           VARCHAR2(400),
  CHQ_IN_USU_INC       NUMBER,
  CHQ_ST_USU_INC       VARCHAR2(60),
  CHQ_DT_INC           DATE          DEFAULT SYSDATE NOT NULL,
  CHQ_IN_USU_ALT       NUMBER,
  CHQ_ST_USU_ALT       VARCHAR2(60),
  CHQ_DT_ALT           DATE,
  CONSTRAINT CCS_PK_GFIN_CHQ_EXT PRIMARY KEY (CUS_IN_SEQUENCIA),
  CONSTRAINT CCS_CK_GFIN_CHQ_EXT_DEV CHECK (CHQ_CH_DEVOL IN ('P','R','A','C'))
)
/
COMMENT ON TABLE MEGA.CCS_TB_GFIN_CHQ_EXT IS 'Gestor Financeiro - dados novos do cheque (CUS_FIN_CHEQUESCRE): CPF/CNPJ do emitente, emissao real, apresentacoes, devolucao (P pendente/R reapresentado/A reaberto/C resolvido), lote de deposito'
/
CREATE TABLE MEGA.CCS_TB_GFIN_CHQ_LOG (
  LOG_IN_CODIGO        NUMBER        NOT NULL,
  LOG_ST_TOKEN         VARCHAR2(40)  NOT NULL,
  LOG_ST_ACAO          VARCHAR2(12)  NOT NULL,
  LOG_CH_STATUS        CHAR(1)       NOT NULL,
  CUS_IN_SEQUENCIA     NUMBER,
  ORG_IN_CODIGO        NUMBER,
  FIL_IN_CODIGO        NUMBER,
  LOG_RE_VALOR         NUMBER,
  LOG_ST_DETALHE       VARCHAR2(2000),
  LOG_ST_MENSAGEM      VARCHAR2(1500),
  ACAOM_IN_SEQUENCIA   NUMBER,
  CHEQR_IN_CTRLBAIXA   NUMBER,
  LOTE_IN_CODIGO       NUMBER,
  USU_IN_CODIGO        NUMBER,
  USU_ST_LOGIN         VARCHAR2(60),
  LOG_DT_INCLUSAO      DATE          DEFAULT SYSDATE NOT NULL,
  EST_USU_IN_CODIGO    NUMBER,
  EST_USU_ST_LOGIN     VARCHAR2(60),
  EST_DT               DATE,
  CONSTRAINT CCS_PK_GFIN_CHQ_LOG PRIMARY KEY (LOG_IN_CODIGO),
  CONSTRAINT CCS_UK_GFIN_CHQ_LOG_TOKEN UNIQUE (LOG_ST_TOKEN),
  CONSTRAINT CCS_CK_GFIN_CHQ_LOG_ST CHECK (LOG_CH_STATUS IN ('B','S','X','E'))
)
/
COMMENT ON TABLE MEGA.CCS_TB_GFIN_CHQ_LOG IS 'Gestor Financeiro - auditoria das acoes da tela Cheques. STATUS: B gravado / S simulado / X recusado / E estornado'
/
CREATE INDEX MEGA.CCS_IX_GFIN_CHQ_LOG_SEQ ON MEGA.CCS_TB_GFIN_CHQ_LOG (CUS_IN_SEQUENCIA, LOG_DT_INCLUSAO)
/
CREATE SEQUENCE MEGA.CCS_SEQ_GFIN_CHQ_LOG START WITH 1 INCREMENT BY 1 NOCACHE
/
CREATE OR REPLACE VIEW MEGA.CCS_VW_GFIN_CHQ AS
SELECT C.CUS_IN_SEQUENCIA                                   SEQ,
       C.ORG_IN_CODIGO                                      ORG,
       C.FIL_IN_CODIGO                                      FIL,
       C.AGN_IN_CODIGO                                      AGN,
       A.AGN_ST_NOME                                        AGN_NOME,
       A.AGN_ST_FANTASIA                                    AGN_FANTASIA,
       A.AGN_ST_CGC                                         AGN_CGC,
       C.BAN_IN_NUMERO                                      BANCO,
       B.BAN_ST_NOME                                        BANCO_NOME,
       C.CHEQR_ST_AGENCIA                                   AGENCIA,
       C.CHEQR_ST_CONTACORRENTE                             CONTA,
       C.CHEQR_IN_NUMEROCHEQUE                              NUMERO,
       C.CHEQR_DT_DATA                                      DT_CADASTRO,
       C.CHEQR_DT_DATAPRE                                   DT_PRE,
       E.CHQ_DT_EMISSAO                                     DT_EMISSAO,
       C.CHEQR_RE_VALOR                                     VALOR,
       NVL(C.CHEQR_RE_SALDOREC, 0)                          SALDO_REC,
       NVL(C.CHEQR_RE_SALDOPAG, 0)                          SALDO_PAG,
       C.CHEQR_BO_TERCEIRO                                  TERCEIRO,
       C.CHEQR_ST_EMITENTE                                  EMITENTE,
       E.CHQ_ST_CPFCNPJ                                     CPFCNPJ,
       C.CHEQR_CH_STATUS                                    STATUS,
       C.CHEQR_ST_STATUS                                    STATUS_TXT,
       C.CHEQR_CH_TIPO                                      TIPO,
       C.CHEQR_ST_CODBARRAS                                 CODBARRAS,
       C.CMC7                                               CMC7,
       C.TROCA_CHEQR_IN_SEQUENCIA                           TROCA_SEQ,
       C.REP_IN_CODIGO                                      REP,
       C.CPA_AGN_IN_CODIGO                                  CPA_AGN,
       C.CHEQR_IN_INCLUSAO                                  INC_USU,
       C.CHEQR_DT_INCLUSAO                                  DT_INC,
       C.CHEQR_IN_ALTERACAO                                 ALT_USU,
       C.CHEQR_DT_ALTERACAO                                 DT_ALT,
       NVL(E.CHQ_IN_APRESENT, 1)                            APRESENT,
       E.CHQ_CH_DEVOL                                       DEVOL,
       E.LOTE_IN_CODIGO                                     LOTE,
       E.CHQ_ST_OBS                                         OBS,
       NVL(O.QT, 0)                                         QT_OCO,
       O.ULT_OCO                                            ULT_OCO,
       O.ULT_DT                                             ULT_OCO_DT,
       CASE WHEN NVL(C.CHEQR_RE_SALDOREC, 0) <= 0 THEN 'BAIXADO'
            WHEN NVL(C.CHEQR_RE_SALDOREC, 0) < C.CHEQR_RE_VALOR THEN 'PARCIAL'
            ELSE 'SEM_BAIXA' END                            SIT_CR,
       CASE WHEN C.CHEQR_CH_STATUS = 'D' THEN
                 CASE WHEN E.CHQ_CH_DEVOL = 'R' THEN 'REAPRESENTADO' ELSE 'DEVOLVIDO' END
            WHEN E.LOTE_IN_CODIGO IS NOT NULL THEN 'DEPOSITADO'
            WHEN NVL(C.CHEQR_RE_SALDOPAG, 0) <= 0 THEN 'REPASSADO'
            WHEN NVL(C.CHEQR_RE_SALDOPAG, 0) < C.CHEQR_RE_VALOR THEN 'REPASSE_PARCIAL'
            WHEN NVL(C.CHEQR_DT_DATAPRE, C.CHEQR_DT_DATA) > TRUNC(SYSDATE) THEN 'A_COMPENSAR'
            ELSE 'DISPONIVEL' END                           SITUACAO
  FROM MEGA.CUS_FIN_CHEQUESCRE C
  LEFT JOIN MEGA.CCS_TB_GFIN_CHQ_EXT E ON E.CUS_IN_SEQUENCIA = C.CUS_IN_SEQUENCIA
  LEFT JOIN MEGA.GLO_AGENTES A ON A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1 AND A.AGN_IN_CODIGO = C.AGN_IN_CODIGO
  LEFT JOIN MEGA.GLO_BANCO B ON B.BAN_IN_NUMERO = TO_NUMBER(REGEXP_SUBSTR(C.BAN_IN_NUMERO, '^[0-9]+$'))
  LEFT JOIN (SELECT X.CUS_IN_SEQUENCIA, COUNT(*) QT,
                    MAX(X.CUSO_ST_OCORRENCIA) KEEP (DENSE_RANK LAST ORDER BY X.CUSO_IN_CODIGO) ULT_OCO,
                    MAX(X.CUSO_DT_DATA)       KEEP (DENSE_RANK LAST ORDER BY X.CUSO_IN_CODIGO) ULT_DT
               FROM MEGA.CUS_FIN_CHEQUESCRE_OCO X
              GROUP BY X.CUS_IN_SEQUENCIA) O ON O.CUS_IN_SEQUENCIA = C.CUS_IN_SEQUENCIA
/
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_CHQ_LOGA (
    P_TOKEN   IN VARCHAR2,
    P_ACAO    IN VARCHAR2,
    P_SEQ     IN NUMBER,
    P_ORG     IN NUMBER,
    P_FIL     IN NUMBER,
    P_VALOR   IN NUMBER,
    P_DETALHE IN VARCHAR2,
    P_USU     IN NUMBER,
    P_LOGIN   IN VARCHAR2,
    P_LOG     OUT NUMBER
) IS
    /* [02/12/2026 - Alexandre Carvalho] Abre a linha de log (status X ate o wrapper concluir). Transacao autonoma NAO: a linha
       segue a transacao do wrapper (que sempre comita no fim, com o status final). */
BEGIN
    SELECT MEGA.CCS_SEQ_GFIN_CHQ_LOG.NEXTVAL INTO P_LOG FROM DUAL;
    INSERT INTO MEGA.CCS_TB_GFIN_CHQ_LOG (LOG_IN_CODIGO, LOG_ST_TOKEN, LOG_ST_ACAO, LOG_CH_STATUS, CUS_IN_SEQUENCIA, ORG_IN_CODIGO, FIL_IN_CODIGO,
                                          LOG_RE_VALOR, LOG_ST_DETALHE, USU_IN_CODIGO, USU_ST_LOGIN, LOG_DT_INCLUSAO)
    VALUES (P_LOG, P_TOKEN, P_ACAO, 'X', P_SEQ, P_ORG, P_FIL, P_VALOR, SUBSTR(P_DETALHE, 1, 2000), P_USU, SUBSTR(P_LOGIN, 1, 60), SYSDATE);
END CCS_P_GFIN_CHQ_LOGA;
/
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_CHQ_INCLUI (
    P_TOKEN     IN VARCHAR2,
    P_ORG       IN NUMBER,
    P_FIL       IN NUMBER,
    P_AGN       IN NUMBER,
    P_BANCO     IN VARCHAR2,
    P_AGENCIA   IN VARCHAR2,
    P_CONTA     IN VARCHAR2,
    P_NUMERO    IN VARCHAR2,
    P_DATAPRE   IN DATE,
    P_EMISSAO   IN DATE,
    P_VALOR     IN NUMBER,
    P_EMITENTE  IN VARCHAR2,
    P_CPFCNPJ   IN VARCHAR2,
    P_CMC7      IN VARCHAR2,
    P_CODBARRAS IN VARCHAR2,
    P_TIPO      IN VARCHAR2,
    P_OBS       IN VARCHAR2,
    P_USU       IN NUMBER,
    P_LOGIN     IN VARCHAR2,
    P_SIMULAR   IN VARCHAR2 DEFAULT 'N'
) IS
    /* [02/12/2026 - Alexandre Carvalho] INCLUSAO DE CHEQUE PELO GESTOR. Grava em MEGA.CUS_FIN_CHEQUESCRE exatamente como a tela do Mega
       (cheque 8667 dissecado em 02/12: org/fil, conta 1100 tau N, agente tau C, terceiro S, origem M, selplan N, tipo C) e deixa o trigger
       CCS_T_CTRL_CHEQ fazer o resto (saldos = valor, conta de origem 1100, CHEQR_DT_DATA = hoje, CUS_IN_SEQUENCIA = MAX+1).
       A data de emissao digitada vai para CCS_TB_GFIN_CHQ_EXT (decisao 1 do plano: o trigger do Mega continua trocando a data pela do dia).
       MAX+1 com dois usuarios ao mesmo tempo = ORA-00001: tenta de novo ate 3x (o trigger recalcula a cada tentativa).
       Regras: valor > 0; Data Pre obrigatoria e >= emissao; agente existe; cheque (banco+agencia+conta+numero) nao pode repetir.
       Resultado no log (token): status B gravado / S simulado / X recusado, CUS_IN_SEQUENCIA e mensagem. Nunca propaga erro de regra. */
    W_LOG NUMBER; W_ST CHAR(1); W_MSG VARCHAR2(1500); W_SEQ NUMBER; W_N NUMBER; W_TENTA NUMBER := 0;
    W_BANCO VARCHAR2(32) := SUBSTR(TRIM(P_BANCO), 1, 32);
    W_AGENCIA VARCHAR2(10) := SUBSTR(TRIM(P_AGENCIA), 1, 10);
    W_CONTA VARCHAR2(20) := SUBSTR(TRIM(P_CONTA), 1, 20);
    W_NUMERO VARCHAR2(32) := SUBSTR(TRIM(P_NUMERO), 1, 32);
    W_TIPO CHAR(1) := NVL(SUBSTR(P_TIPO, 1, 1), 'C');
    W_USU_MEGA NUMBER := CASE WHEN P_USU BETWEEN 1 AND 999 THEN P_USU END;
BEGIN
    MEGA.CCS_P_GFIN_CHQ_LOGA(P_TOKEN, 'INCLUI', NULL, P_ORG, P_FIL, P_VALOR,
        'agn=' || P_AGN || ' banco=' || W_BANCO || ' ag=' || W_AGENCIA || ' cc=' || W_CONTA || ' num=' || W_NUMERO || ' pre=' || TO_CHAR(P_DATAPRE, 'DD/MM/YYYY')
        || ' emissao=' || TO_CHAR(P_EMISSAO, 'DD/MM/YYYY') || ' valor=' || P_VALOR || ' emit=' || SUBSTR(P_EMITENTE, 1, 50) || ' doc=' || P_CPFCNPJ || ' tipo=' || W_TIPO,
        P_USU, P_LOGIN, W_LOG);
    SAVEPOINT SP_GFIN_CHQ;
    BEGIN
        IF NVL(P_VALOR, 0) <= 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Informe o valor do cheque.'); END IF;
        IF P_DATAPRE IS NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Informe a Data Pre (bom para).'); END IF;
        IF P_EMISSAO IS NOT NULL AND TRUNC(P_DATAPRE) < TRUNC(P_EMISSAO) THEN RAISE_APPLICATION_ERROR(-20100, 'A Data Pre nao pode ser anterior a emissao.'); END IF;
        IF W_TIPO NOT IN ('C', 'D') THEN RAISE_APPLICATION_ERROR(-20100, 'Tipo invalido (C = cheque, D = dinheiro).'); END IF;
        IF W_TIPO = 'C' AND (W_NUMERO IS NULL OR W_BANCO IS NULL) THEN RAISE_APPLICATION_ERROR(-20100, 'Informe banco e numero do cheque.'); END IF;
        IF P_ORG IS NULL OR P_FIL IS NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Informe organizacao e filial.'); END IF;
        SELECT COUNT(*) INTO W_N FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1 AND A.AGN_IN_CODIGO = P_AGN;
        IF W_N = 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Agente ' || P_AGN || ' nao existe.'); END IF;
        IF W_TIPO = 'C' THEN
            SELECT COUNT(*), MIN(CUS_IN_SEQUENCIA) INTO W_N, W_SEQ FROM MEGA.CUS_FIN_CHEQUESCRE C
             WHERE TRIM(C.BAN_IN_NUMERO) = W_BANCO AND NVL(TRIM(C.CHEQR_ST_AGENCIA), '-') = NVL(W_AGENCIA, '-')
               AND NVL(TRIM(C.CHEQR_ST_CONTACORRENTE), '-') = NVL(W_CONTA, '-') AND TRIM(C.CHEQR_IN_NUMEROCHEQUE) = W_NUMERO;
            IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ja cadastrado (sequencia ' || W_SEQ || '): mesmo banco, agencia, conta e numero.'); END IF;
        END IF;
        BEGIN
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('vUSU_IN_CODIGO', P_USU);
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('VUSU_IN_CODIGO', P_USU);
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('VCOMP_ST_NOME', 'GESTOR FINANCEIRO');
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
        LOOP
            W_TENTA := W_TENTA + 1;
            SAVEPOINT SP_GFIN_CHQ_INS;
            BEGIN
                INSERT INTO MEGA.CUS_FIN_CHEQUESCRE
                    (ORG_TAB_IN_CODIGO, ORG_PAD_IN_CODIGO, ORG_IN_CODIGO, ORG_TAU_ST_CODIGO, FIL_IN_CODIGO,
                     CTA_AGN_TAB_IN_CODIGO, CTA_AGN_PAD_IN_CODIGO, CTA_AGN_IN_CODIGO, CTA_AGN_TAU_ST_CODIGO,
                     AGN_TAB_IN_CODIGO, AGN_PAD_IN_CODIGO, AGN_IN_CODIGO, AGN_TAU_ST_CODIGO,
                     BAN_IN_NUMERO, CHEQR_ST_AGENCIA, CHEQR_ST_CONTACORRENTE, CHEQR_IN_NUMEROCHEQUE,
                     CHEQR_DT_DATA, CHEQR_DT_DATAPRE, CHEQR_RE_VALOR, CHEQR_BO_TERCEIRO, CHEQR_ST_EMITENTE, CHEQR_CH_STATUS,
                     CHEQR_IN_INCLUSAO, CHEQR_DT_INCLUSAO, CHEQR_IN_ALTERACAO, CHEQR_DT_ALTERACAO, CHEQR_BO_SELPLAN, CHEQR_CH_TIPO,
                     CHEQR_ST_CODBARRAS, CMC7, CUS_CH_ORIGEM, CUS_IN_SEQUENCIA)
                VALUES
                    (53, 1, P_ORG, 'G', P_FIL,
                     53, 1, 1100, 'N',
                     53, 1, P_AGN, 'C',
                     W_BANCO, W_AGENCIA, W_CONTA, W_NUMERO,
                     NVL(TRUNC(P_EMISSAO), TRUNC(SYSDATE)), TRUNC(P_DATAPRE), ROUND(P_VALOR, 2), 'S', SUBSTR(TRIM(P_EMITENTE), 1, 50), 'B',
                     W_USU_MEGA, SYSDATE, W_USU_MEGA, SYSDATE, 'N', W_TIPO,
                     SUBSTR(TRIM(P_CODBARRAS), 1, 50), SUBSTR(TRIM(P_CMC7), 1, 100), 'M', 0)
                RETURNING CUS_IN_SEQUENCIA INTO W_SEQ;
                /* a PK do Mega e (org, fil, seq): em filiais diferentes o MAX+1 do trigger nao estoura ORA-00001 - confere a unicidade a mao */
                SELECT COUNT(*) INTO W_N FROM MEGA.CUS_FIN_CHEQUESCRE WHERE CUS_IN_SEQUENCIA = W_SEQ;
                IF W_N > 1 THEN RAISE DUP_VAL_ON_INDEX; END IF;
                EXIT;
            EXCEPTION
                WHEN DUP_VAL_ON_INDEX THEN
                    ROLLBACK TO SP_GFIN_CHQ_INS;
                    IF W_TENTA >= 3 THEN RAISE_APPLICATION_ERROR(-20100, 'Nao consegui gerar a sequencia do cheque (outro usuario incluindo ao mesmo tempo). Tente de novo.'); END IF;
            END;
        END LOOP;
        INSERT INTO MEGA.CCS_TB_GFIN_CHQ_EXT (CUS_IN_SEQUENCIA, CHQ_ST_CPFCNPJ, CHQ_DT_EMISSAO, CHQ_IN_APRESENT, CHQ_ST_OBS, CHQ_IN_USU_INC, CHQ_ST_USU_INC, CHQ_DT_INC)
        VALUES (W_SEQ, SUBSTR(REGEXP_REPLACE(P_CPFCNPJ, '[^0-9]', ''), 1, 18), TRUNC(P_EMISSAO), 1, SUBSTR(P_OBS, 1, 400), P_USU, SUBSTR(P_LOGIN, 1, 60), SYSDATE);
        IF NVL(P_SIMULAR, 'N') = 'S' THEN
            W_MSG := 'Simulacao sem erro: cheque ' || W_NUMERO || ' R$ ' || TO_CHAR(P_VALOR, 'FM999G999G990D00') || '. Nada foi gravado.';
            ROLLBACK TO SP_GFIN_CHQ;
            W_ST := 'S'; W_SEQ := NULL;
        ELSE
            W_ST := 'B'; W_MSG := 'Cheque incluido: sequencia ' || W_SEQ || '.';
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            W_MSG := SUBSTR(REGEXP_REPLACE(SQLERRM, '^ORA-20100: ', ''), 1, 1500);
            ROLLBACK TO SP_GFIN_CHQ;
            W_ST := 'X'; W_SEQ := NULL;
    END;
    UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_CH_STATUS = W_ST, LOG_ST_MENSAGEM = W_MSG, CUS_IN_SEQUENCIA = W_SEQ WHERE LOG_IN_CODIGO = W_LOG;
    COMMIT;
END CCS_P_GFIN_CHQ_INCLUI;
/
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_CHQ_ALTERA (
    P_TOKEN     IN VARCHAR2,
    P_SEQ       IN NUMBER,
    P_AGN       IN NUMBER,
    P_BANCO     IN VARCHAR2,
    P_AGENCIA   IN VARCHAR2,
    P_CONTA     IN VARCHAR2,
    P_NUMERO    IN VARCHAR2,
    P_DATAPRE   IN DATE,
    P_EMISSAO   IN DATE,
    P_VALOR     IN NUMBER,
    P_EMITENTE  IN VARCHAR2,
    P_CPFCNPJ   IN VARCHAR2,
    P_CMC7      IN VARCHAR2,
    P_CODBARRAS IN VARCHAR2,
    P_OBS       IN VARCHAR2,
    P_USU       IN NUMBER,
    P_LOGIN     IN VARCHAR2,
    P_SIMULAR   IN VARCHAR2 DEFAULT 'N'
) IS
    /* [02/12/2026 - Alexandre Carvalho] ALTERACAO DE CHEQUE PELO GESTOR. Regra do plano (F1): cheque com ocorrencia (baixa, repasse, deposito,
       devolucao) ou status D NAO pode ter valor, banco, agencia, conta, numero nem agente alterados - so Data Pre, emissao, emitente,
       CPF/CNPJ e observacao. Toda troca de Data Pre fica no log (detalhe antes -> depois); o trigger do Mega loga so CHEQR_DT_DATA. */
    W_LOG NUMBER; W_ST CHAR(1); W_MSG VARCHAR2(1500); W_N NUMBER; W_DET VARCHAR2(2000);
    C MEGA.CUS_FIN_CHEQUESCRE%ROWTYPE;
    W_TRAVADO BOOLEAN;
    W_BANCO VARCHAR2(32) := SUBSTR(TRIM(P_BANCO), 1, 32);
    W_AGENCIA VARCHAR2(10) := SUBSTR(TRIM(P_AGENCIA), 1, 10);
    W_CONTA VARCHAR2(20) := SUBSTR(TRIM(P_CONTA), 1, 20);
    W_NUMERO VARCHAR2(32) := SUBSTR(TRIM(P_NUMERO), 1, 32);
    W_USU_MEGA NUMBER := CASE WHEN P_USU BETWEEN 1 AND 999 THEN P_USU END;
BEGIN
    MEGA.CCS_P_GFIN_CHQ_LOGA(P_TOKEN, 'ALTERA', P_SEQ, NULL, NULL, P_VALOR, NULL, P_USU, P_LOGIN, W_LOG);
    SAVEPOINT SP_GFIN_CHQ;
    BEGIN
        BEGIN
            SELECT * INTO C FROM MEGA.CUS_FIN_CHEQUESCRE WHERE CUS_IN_SEQUENCIA = P_SEQ FOR UPDATE;
        EXCEPTION WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || P_SEQ || ' nao encontrado.');
        END;
        SELECT COUNT(*) INTO W_N FROM MEGA.CUS_FIN_CHEQUESCRE_OCO WHERE CUS_IN_SEQUENCIA = P_SEQ;
        W_TRAVADO := (W_N > 0) OR (C.CHEQR_CH_STATUS = 'D') OR (NVL(C.CHEQR_RE_SALDOREC, 0) <> C.CHEQR_RE_VALOR) OR (NVL(C.CHEQR_RE_SALDOPAG, 0) <> C.CHEQR_RE_VALOR);
        IF P_DATAPRE IS NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Informe a Data Pre (bom para).'); END IF;
        IF P_EMISSAO IS NOT NULL AND TRUNC(P_DATAPRE) < TRUNC(P_EMISSAO) THEN RAISE_APPLICATION_ERROR(-20100, 'A Data Pre nao pode ser anterior a emissao.'); END IF;
        IF W_TRAVADO THEN
            IF ROUND(NVL(P_VALOR, C.CHEQR_RE_VALOR), 2) <> C.CHEQR_RE_VALOR OR NVL(P_AGN, C.AGN_IN_CODIGO) <> C.AGN_IN_CODIGO
               OR NVL(W_BANCO, '-') <> NVL(TRIM(C.BAN_IN_NUMERO), '-') OR NVL(W_AGENCIA, '-') <> NVL(TRIM(C.CHEQR_ST_AGENCIA), '-')
               OR NVL(W_CONTA, '-') <> NVL(TRIM(C.CHEQR_ST_CONTACORRENTE), '-') OR NVL(W_NUMERO, '-') <> NVL(TRIM(C.CHEQR_IN_NUMEROCHEQUE), '-') THEN
                RAISE_APPLICATION_ERROR(-20100, 'Cheque com movimentacao (baixa, repasse, deposito ou devolucao): valor, banco, agencia, conta, numero e agente nao podem ser alterados.');
            END IF;
        ELSE
            IF NVL(P_VALOR, 0) <= 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Informe o valor do cheque.'); END IF;
            SELECT COUNT(*) INTO W_N FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1 AND A.AGN_IN_CODIGO = P_AGN;
            IF W_N = 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Agente ' || P_AGN || ' nao existe.'); END IF;
            IF C.CHEQR_CH_TIPO = 'C' THEN
                SELECT COUNT(*) INTO W_N FROM MEGA.CUS_FIN_CHEQUESCRE X
                 WHERE X.CUS_IN_SEQUENCIA <> P_SEQ AND TRIM(X.BAN_IN_NUMERO) = W_BANCO AND NVL(TRIM(X.CHEQR_ST_AGENCIA), '-') = NVL(W_AGENCIA, '-')
                   AND NVL(TRIM(X.CHEQR_ST_CONTACORRENTE), '-') = NVL(W_CONTA, '-') AND TRIM(X.CHEQR_IN_NUMEROCHEQUE) = W_NUMERO;
                IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Ja existe outro cheque com o mesmo banco, agencia, conta e numero.'); END IF;
            END IF;
        END IF;
        W_DET := 'pre ' || TO_CHAR(C.CHEQR_DT_DATAPRE, 'DD/MM/YYYY') || ' -> ' || TO_CHAR(P_DATAPRE, 'DD/MM/YYYY')
              || CASE WHEN NOT W_TRAVADO THEN ' | valor ' || C.CHEQR_RE_VALOR || ' -> ' || P_VALOR || ' | agn ' || C.AGN_IN_CODIGO || ' -> ' || P_AGN
                      || ' | ' || TRIM(C.BAN_IN_NUMERO) || '/' || TRIM(C.CHEQR_ST_AGENCIA) || '/' || TRIM(C.CHEQR_ST_CONTACORRENTE) || '/' || TRIM(C.CHEQR_IN_NUMEROCHEQUE)
                      || ' -> ' || W_BANCO || '/' || W_AGENCIA || '/' || W_CONTA || '/' || W_NUMERO END
              || ' | emit ' || SUBSTR(C.CHEQR_ST_EMITENTE, 1, 40) || ' -> ' || SUBSTR(P_EMITENTE, 1, 40) || ' | obs=' || SUBSTR(P_OBS, 1, 100);
        BEGIN
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('vUSU_IN_CODIGO', P_USU);
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('VUSU_IN_CODIGO', P_USU);
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('VCOMP_ST_NOME', 'GESTOR FINANCEIRO');
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
        IF W_TRAVADO THEN
            UPDATE MEGA.CUS_FIN_CHEQUESCRE
               SET CHEQR_DT_DATAPRE = TRUNC(P_DATAPRE), CHEQR_ST_EMITENTE = NVL(SUBSTR(TRIM(P_EMITENTE), 1, 50), CHEQR_ST_EMITENTE),
                   CHEQR_IN_ALTERACAO = NVL(W_USU_MEGA, CHEQR_IN_ALTERACAO), CHEQR_DT_ALTERACAO = SYSDATE
             WHERE CUS_IN_SEQUENCIA = P_SEQ;
        ELSE
            UPDATE MEGA.CUS_FIN_CHEQUESCRE
               SET AGN_IN_CODIGO = P_AGN, BAN_IN_NUMERO = W_BANCO, CHEQR_ST_AGENCIA = W_AGENCIA, CHEQR_ST_CONTACORRENTE = W_CONTA,
                   CHEQR_IN_NUMEROCHEQUE = W_NUMERO, CHEQR_DT_DATAPRE = TRUNC(P_DATAPRE), CHEQR_RE_VALOR = ROUND(P_VALOR, 2),
                   CHEQR_RE_SALDOREC = ROUND(P_VALOR, 2), CHEQR_RE_SALDOPAG = ROUND(P_VALOR, 2),
                   CHEQR_ST_EMITENTE = SUBSTR(TRIM(P_EMITENTE), 1, 50), CHEQR_ST_CODBARRAS = SUBSTR(TRIM(P_CODBARRAS), 1, 50), CMC7 = SUBSTR(TRIM(P_CMC7), 1, 100),
                   CHEQR_IN_ALTERACAO = NVL(W_USU_MEGA, CHEQR_IN_ALTERACAO), CHEQR_DT_ALTERACAO = SYSDATE
             WHERE CUS_IN_SEQUENCIA = P_SEQ;
        END IF;
        MERGE INTO MEGA.CCS_TB_GFIN_CHQ_EXT E USING (SELECT P_SEQ S FROM DUAL) X ON (E.CUS_IN_SEQUENCIA = X.S)
        WHEN MATCHED THEN UPDATE SET E.CHQ_ST_CPFCNPJ = SUBSTR(REGEXP_REPLACE(P_CPFCNPJ, '[^0-9]', ''), 1, 18), E.CHQ_DT_EMISSAO = TRUNC(P_EMISSAO), E.CHQ_ST_OBS = SUBSTR(P_OBS, 1, 400),
                                     E.CHQ_IN_USU_ALT = P_USU, E.CHQ_ST_USU_ALT = SUBSTR(P_LOGIN, 1, 60), E.CHQ_DT_ALT = SYSDATE
        WHEN NOT MATCHED THEN INSERT (CUS_IN_SEQUENCIA, CHQ_ST_CPFCNPJ, CHQ_DT_EMISSAO, CHQ_IN_APRESENT, CHQ_ST_OBS, CHQ_IN_USU_INC, CHQ_ST_USU_INC, CHQ_DT_INC)
                              VALUES (P_SEQ, SUBSTR(REGEXP_REPLACE(P_CPFCNPJ, '[^0-9]', ''), 1, 18), TRUNC(P_EMISSAO), 1, SUBSTR(P_OBS, 1, 400), P_USU, SUBSTR(P_LOGIN, 1, 60), SYSDATE);
        IF NVL(P_SIMULAR, 'N') = 'S' THEN
            W_MSG := 'Simulacao sem erro. Nada foi gravado.'; ROLLBACK TO SP_GFIN_CHQ; W_ST := 'S';
        ELSE
            W_ST := 'B'; W_MSG := 'Cheque ' || P_SEQ || ' alterado.';
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            W_MSG := SUBSTR(REGEXP_REPLACE(SQLERRM, '^ORA-20100: ', ''), 1, 1500);
            ROLLBACK TO SP_GFIN_CHQ;
            W_ST := 'X';
    END;
    UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_CH_STATUS = W_ST, LOG_ST_MENSAGEM = W_MSG, LOG_ST_DETALHE = SUBSTR(W_DET, 1, 2000) WHERE LOG_IN_CODIGO = W_LOG;
    COMMIT;
END CCS_P_GFIN_CHQ_ALTERA;
/
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_CHQ_EXCLUI (
    P_TOKEN     IN VARCHAR2,
    P_SEQ       IN NUMBER,
    P_MOTIVO    IN VARCHAR2,
    P_USU       IN NUMBER,
    P_LOGIN     IN VARCHAR2,
    P_SIMULAR   IN VARCHAR2 DEFAULT 'N'
) IS
    /* [02/12/2026 - Alexandre Carvalho] EXCLUSAO DE CHEQUE PELO GESTOR: so cheque sem nenhuma ocorrencia, status B, saldos intactos e sem
       lote de deposito. O trigger CCS_T_CHQ_LOG_DEL do Mega registra a exclusao em CUS_FIN_CHEQUESCRE_LOG; o detalhe fica no log do Gestor. */
    W_LOG NUMBER; W_ST CHAR(1); W_MSG VARCHAR2(1500); W_N NUMBER;
    C MEGA.CUS_FIN_CHEQUESCRE%ROWTYPE; E MEGA.CCS_TB_GFIN_CHQ_EXT%ROWTYPE;
BEGIN
    MEGA.CCS_P_GFIN_CHQ_LOGA(P_TOKEN, 'EXCLUI', P_SEQ, NULL, NULL, NULL, 'motivo=' || SUBSTR(P_MOTIVO, 1, 400), P_USU, P_LOGIN, W_LOG);
    SAVEPOINT SP_GFIN_CHQ;
    BEGIN
        BEGIN
            SELECT * INTO C FROM MEGA.CUS_FIN_CHEQUESCRE WHERE CUS_IN_SEQUENCIA = P_SEQ FOR UPDATE;
        EXCEPTION WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || P_SEQ || ' nao encontrado.');
        END;
        IF TRIM(P_MOTIVO) IS NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Informe o motivo da exclusao.'); END IF;
        SELECT COUNT(*) INTO W_N FROM MEGA.CUS_FIN_CHEQUESCRE_OCO WHERE CUS_IN_SEQUENCIA = P_SEQ;
        IF W_N > 0 OR C.CHEQR_CH_STATUS = 'D' OR NVL(C.CHEQR_RE_SALDOREC, 0) <> C.CHEQR_RE_VALOR OR NVL(C.CHEQR_RE_SALDOPAG, 0) <> C.CHEQR_RE_VALOR THEN
            RAISE_APPLICATION_ERROR(-20100, 'Cheque com movimentacao nao pode ser excluido. Estorne a baixa/repasse pelo Mega ou trate a devolucao.');
        END IF;
        BEGIN
            SELECT * INTO E FROM MEGA.CCS_TB_GFIN_CHQ_EXT WHERE CUS_IN_SEQUENCIA = P_SEQ;
            IF E.LOTE_IN_CODIGO IS NOT NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque em lote de deposito ' || E.LOTE_IN_CODIGO || ': desfaca o lote antes.'); END IF;
        EXCEPTION WHEN NO_DATA_FOUND THEN NULL;
        END;
        BEGIN
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('vUSU_IN_CODIGO', P_USU);
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('VUSU_IN_CODIGO', P_USU);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
        UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG
           SET LOG_ST_DETALHE = SUBSTR(LOG_ST_DETALHE || ' | excluido: fil=' || C.FIL_IN_CODIGO || ' agn=' || C.AGN_IN_CODIGO || ' banco=' || TRIM(C.BAN_IN_NUMERO) || ' ag=' || TRIM(C.CHEQR_ST_AGENCIA)
                                       || ' cc=' || TRIM(C.CHEQR_ST_CONTACORRENTE) || ' num=' || TRIM(C.CHEQR_IN_NUMEROCHEQUE) || ' pre=' || TO_CHAR(C.CHEQR_DT_DATAPRE, 'DD/MM/YYYY')
                                       || ' valor=' || C.CHEQR_RE_VALOR || ' emit=' || SUBSTR(C.CHEQR_ST_EMITENTE, 1, 50), 1, 2000),
               LOG_RE_VALOR = C.CHEQR_RE_VALOR, ORG_IN_CODIGO = C.ORG_IN_CODIGO, FIL_IN_CODIGO = C.FIL_IN_CODIGO
         WHERE LOG_IN_CODIGO = W_LOG;
        DELETE FROM MEGA.CCS_TB_GFIN_CHQ_EXT WHERE CUS_IN_SEQUENCIA = P_SEQ;
        DELETE FROM MEGA.CUS_FIN_CHEQUESCRE WHERE CUS_IN_SEQUENCIA = P_SEQ;
        IF NVL(P_SIMULAR, 'N') = 'S' THEN
            W_MSG := 'Simulacao sem erro. Nada foi gravado.'; ROLLBACK TO SP_GFIN_CHQ; W_ST := 'S';
        ELSE
            W_ST := 'B'; W_MSG := 'Cheque ' || P_SEQ || ' excluido.';
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            W_MSG := SUBSTR(REGEXP_REPLACE(SQLERRM, '^ORA-20100: ', ''), 1, 1500);
            ROLLBACK TO SP_GFIN_CHQ;
            W_ST := 'X';
    END;
    UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_CH_STATUS = W_ST, LOG_ST_MENSAGEM = W_MSG WHERE LOG_IN_CODIGO = W_LOG;
    COMMIT;
END CCS_P_GFIN_CHQ_EXCLUI;
/
