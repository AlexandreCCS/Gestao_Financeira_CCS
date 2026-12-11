-- [10/12/2026 macmini] Quality (OCPDB493) - Cheque devolvido v2: REPROCESSA SO O DEPOSITO de uma devolucao ja tratada.
--
-- Problema: entre 17/11 e 26/11 as devolucoes foram tratadas no Baixar e conciliar com a chave BXC_CHD_DEP = 0 (deixada desligada
-- depois da validacao de 26/11, aguardando o OK do financeiro). O motor reabriu as parcelas do cadastro de cheques (org 20/30) e lancou
-- a 971, mas NAO estornou a baixa feita pelo Gestor na linha "DEP CHEQUE" (titulos da org 10 continuaram baixados) e nao lancou a 978.
-- Ex.: cheque 215696 (seq 8144) - 75989-003/75990-005 reabertos na 700, NFCR 54020-001 fil 200 continuou baixado.
--
-- 1) BXC_CHD_DEP = 1: as proximas devolucoes ja fazem o passo do deposito.
-- 2) CCS_P_GFIN_BXC_CHDEV_DEP: roda so o passo 1b do CCS_P_GFIN_BXC_CHDEV_X (mesmo codigo) para uma devolucao existente
--    (CCS_TB_GFIN_BXC_CHDEV.LOG_IN_CODIGO), sem relancar a 971 e sem mexer no cadastro do cheque.
--    Baixa do deposito contabilizada -> recusa "ESTORNE PELO MEGA" (igual ao motor).
--    Resultado: colunas de deposito da CHDEV + mensagem do log da devolucao. A 978 tem log proprio (Desfazer padrao).
--    Simulacao (P_SIMULAR='S') e recusa: linha de log tipo A status S/X com o token, sem acao-movimento.

CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_BXC_CHDEV_DEP (
    P_TOKEN   IN VARCHAR2,
    P_LOG     IN NUMBER,
    P_USU     IN NUMBER,
    P_LOGIN   IN VARCHAR2,
    P_SIMULAR IN VARCHAR2 DEFAULT 'S'
) IS
    /* [10/12/2026 - Alexandre Carvalho] Reprocessa o deposito (passo 1b do CHDEV_X) de uma devolucao tratada com BXC_CHD_DEP = 0. NAO relanca a 971. */
    D MEGA.CCS_TB_GFIN_BXC_CHDEV%ROWTYPE;
    B MEGA.FIN_CONCILIACAO%ROWTYPE;
    L0 MEGA.CCS_TB_GFIN_BXC_LOG%ROWTYPE;
    W_BAN VARCHAR2(3); W_NUM VARCHAR2(20); W_NOME VARCHAR2(100); W_JANELA NUMBER; W_N NUMBER;
    W_DEP_CBA NUMBER; W_DEP_LOG NUMBER; W_DEP_EST CHAR(1); W_LOG978 NUMBER; W_DEPMSG VARCHAR2(500); W_DEPTITS VARCHAR2(1000);
    W_ST CHAR(1); W_MSG VARCHAR2(1500); W_LOGC NUMBER;
    E_OCUPADO EXCEPTION; PRAGMA EXCEPTION_INIT(E_OCUPADO, -54);
BEGIN
    SAVEPOINT SP_CHDEV_DEP0;
    BEGIN
        BEGIN
            SELECT X.* INTO D FROM MEGA.CCS_TB_GFIN_BXC_CHDEV X WHERE X.LOG_IN_CODIGO = P_LOG FOR UPDATE NOWAIT;
        EXCEPTION
            WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Devolucao (log ' || P_LOG || ') nao encontrada.');
            WHEN E_OCUPADO THEN RAISE_APPLICATION_ERROR(-20100, 'Devolucao (log ' || P_LOG || ') em uso.');
        END;
        IF D.CHD_CH_DESFEITO = 'S' THEN RAISE_APPLICATION_ERROR(-20100, 'Devolucao (log ' || P_LOG || ') foi desfeita.'); END IF;
        IF D.CHD_IN_CBA_DEP IS NOT NULL THEN
            RAISE_APPLICATION_ERROR(-20100, 'O deposito desta devolucao ja foi tratado (linha ' || D.CHD_IN_CBA_DEP || '): ' || D.CHD_ST_DEP_MSG);
        END IF;
        SELECT X.* INTO L0 FROM MEGA.CCS_TB_GFIN_BXC_LOG X WHERE X.LOG_IN_CODIGO = P_LOG;
        IF L0.LOG_CH_STATUS <> 'B' THEN RAISE_APPLICATION_ERROR(-20100, 'O log da devolucao (' || P_LOG || ') nao esta gravado (status ' || L0.LOG_CH_STATUS || ').'); END IF;
        SELECT X.* INTO B FROM MEGA.FIN_CONCILIACAO X WHERE X.CBA_IN_SEQUENCIA = D.CBA_IN_SEQUENCIA;
        W_BAN := D.CHD_ST_BANCO; W_NUM := D.CHD_ST_NUMERO;
        SELECT NVL(MAX(PARAM_RE_VALOR), 90) INTO W_JANELA FROM MEGA.CCS_TB_GFIN_PARAM WHERE PARAM_ST_CHAVE = 'BXC_CHD_JANELA';
        SELECT SUBSTR(MAX(A.AGN_ST_NOME), 1, 60) INTO W_NOME FROM MEGA.GLO_AGENTES A WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_IN_CODIGO = D.AGN_IN_CODIGO;
        FIN_PCK_MOVIMENTO.COMP_ST_NOME := 'MEGA'; FIN_PCK_MOVIMENTO.USU_IN_CODIGO := P_USU;

        /* === passo 1b do CCS_P_GFIN_BXC_CHDEV_X (copia; P_LOG = log da devolucao) === */
        SELECT MAX(CBA) KEEP (DENSE_RANK FIRST ORDER BY PRIO, DT DESC, CBA DESC) INTO W_DEP_CBA FROM (
            SELECT P.CBA_IN_SEQUENCIA CBA, P.CBA_DT_DATA DT,
                   CASE WHEN EXISTS (SELECT 1 FROM MEGA.CCS_TB_GFIN_BXC_LOG L WHERE L.CON_IN_SEQUENCIAL = P.CON_IN_SEQUENCIAL AND L.LOG_CH_STATUS = 'B' AND L.LOG_CH_TIPO = 'R') THEN 0
                        WHEN NVL(P.CBA_CH_STATUS, 'N') <> 'S' AND P.CON_IN_SEQUENCIAL IS NULL THEN 1 ELSE 2 END PRIO
              FROM MEGA.FIN_CONCILIACAO P
             WHERE P.AGN_IN_CODIGO = B.AGN_IN_CODIGO AND P.ORG_IN_CODIGO = B.ORG_IN_CODIGO AND P.CBA_CH_NATUREZA = 'C'
               AND UPPER(P.CBA_ST_HISTORICO) LIKE 'DEP CH%' AND LTRIM(REGEXP_SUBSTR(P.CBA_ST_HISTORICO, '[0-9]+$'), '0') = LTRIM(W_NUM, '0')
               AND ABS(P.CBA_RE_VALOR - B.CBA_RE_VALOR) < 0.005 AND TRUNC(P.CBA_DT_DATA) <= TRUNC(B.CBA_DT_DATA) AND TRUNC(P.CBA_DT_DATA) >= TRUNC(B.CBA_DT_DATA) - W_JANELA
               AND NOT EXISTS (SELECT 1 FROM MEGA.CCS_TB_GFIN_BXC_CHDEV X WHERE X.CHD_IN_CBA_DEP = P.CBA_IN_SEQUENCIA AND X.CHD_CH_DESFEITO = 'N'));
        IF W_DEP_CBA IS NULL THEN
            RAISE_APPLICATION_ERROR(-20100, 'deposito do cheque nao encontrado no extrato da conta ' || B.AGN_IN_CODIGO || ' (sem 978)');
        END IF;
        DECLARE
            P MEGA.FIN_CONCILIACAO%ROWTYPE; W_DEP978 NUMBER; W_TOK VARCHAR2(40); W_CT NUMBER; W_TIPO VARCHAR2(1);
        BEGIN
            SELECT X.* INTO P FROM MEGA.FIN_CONCILIACAO X WHERE X.CBA_IN_SEQUENCIA = W_DEP_CBA FOR UPDATE NOWAIT;
            /* a) a baixa do deposito */
            IF NVL(P.CBA_CH_STATUS, 'N') = 'S' OR P.CON_IN_SEQUENCIAL IS NOT NULL THEN
                SELECT MAX(L.LOG_IN_CODIGO), MAX(L.LOG_CH_TIPO) KEEP (DENSE_RANK LAST ORDER BY L.LOG_IN_CODIGO) INTO W_DEP_LOG, W_TIPO
                  FROM MEGA.CCS_TB_GFIN_BXC_LOG L WHERE L.CON_IN_SEQUENCIAL = P.CON_IN_SEQUENCIAL AND L.LOG_CH_STATUS = 'B';
                IF W_DEP_LOG IS NULL OR W_TIPO <> 'R' THEN
                    RAISE_APPLICATION_ERROR(-20100, 'deposito ' || TO_CHAR(P.CBA_DT_DATA, 'DD/MM') || ' conciliado fora da baixa do Gestor: ESTORNE/DESCONCILIE PELO MEGA (978 nao lancada)');
                END IF;
                SELECT COUNT(*) INTO W_CT FROM MEGA.CON_LANCAMENTO C, MEGA.CCS_TB_GFIN_BXC_LOG L
                 WHERE L.LOG_IN_CODIGO = W_DEP_LOG AND C.ACAOM_ORG_IN_CODIGO = L.ORG_IN_CODIGO AND C.ACAOM_IN_SEQUENCIA = L.ACAOM_IN_SEQUENCIA;
                SELECT LISTAGG(T.MOV_ST_DOCUMENTO || '-' || T.MOV_ST_PARCELA || ' fil ' || T.FIL_IN_CODIGO, ', ') WITHIN GROUP (ORDER BY T.LGT_IN_CODIGO) INTO W_DEPTITS
                  FROM MEGA.CCS_TB_GFIN_BXC_LOG_TIT T WHERE T.LOG_IN_CODIGO = W_DEP_LOG;
                IF W_CT > 0 THEN
                    RAISE_APPLICATION_ERROR(-20100, SUBSTR('baixa do deposito ' || TO_CHAR(P.CBA_DT_DATA, 'DD/MM') || ' (log ' || W_DEP_LOG || ': ' || W_DEPTITS || ') JA CONTABILIZADA: ESTORNE PELO MEGA; a 978 entra depois', 1, 500));
                END IF;
                MEGA.CCS_P_GFIN_BXC_ESTORNO_X(W_DEP_LOG, P_USU);
                UPDATE MEGA.CCS_TB_GFIN_BXC_LOG SET LOG_CH_STATUS = 'E', EST_USU_IN_CODIGO = P_USU, EST_USU_ST_LOGIN = SUBSTR(P_LOGIN, 1, 60), EST_DT = SYSDATE,
                       LOG_ST_MENSAGEM = SUBSTR('Estornada pelo cheque devolvido (log ' || P_LOG || ', reprocesso do deposito)', 1, 1500)
                 WHERE LOG_IN_CODIGO = W_DEP_LOG;
                W_DEP_EST := 'S';
            END IF;
            /* b) a 978 com a data do deposito, conciliada com a linha (so se a linha ficou livre) */
            SELECT X.* INTO P FROM MEGA.FIN_CONCILIACAO X WHERE X.CBA_IN_SEQUENCIA = W_DEP_CBA;
            IF NVL(P.CBA_CH_STATUS, 'N') = 'S' OR P.CON_IN_SEQUENCIAL IS NOT NULL THEN
                RAISE_APPLICATION_ERROR(-20100, 'A linha do deposito ' || W_DEP_CBA || ' continua conciliada depois do estorno: trate pelo Mega.');
            END IF;
            SELECT MAX(DEP_IN_CODIGO) INTO W_DEP978 FROM MEGA.CCS_TB_GFIN_BXC_DEPARA WHERE TPD_ST_CODIGO = 'AVCRED' AND ACAO_IN_CODIGO = 978;
            IF W_DEP978 IS NULL THEN RAISE_APPLICATION_ERROR(-20100, 'De-para AVCRED/978 nao encontrado (sql/44).'); END IF;
            W_TOK := SUBSTR(L0.LOG_ST_TOKEN, 1, 34) || '-978';
            SELECT MEGA.CCS_SEQ_GFIN_BXC_LOG.NEXTVAL INTO W_LOG978 FROM DUAL;
            INSERT INTO MEGA.CCS_TB_GFIN_BXC_LOG ( LOG_IN_CODIGO, LOG_ST_TOKEN, LOG_CH_TIPO, LOG_CH_STATUS, LOG_CH_ORIGEM, ORG_IN_CODIGO, LOG_ST_CBAS, DEP_IN_CODIGO, USU_IN_CODIGO, USU_ST_LOGIN, LOG_DT_INCLUSAO )
            VALUES ( W_LOG978, W_TOK, 'A', 'B', NVL(L0.LOG_CH_ORIGEM, 'T'), P.ORG_IN_CODIGO, TO_CHAR(W_DEP_CBA), W_DEP978, P_USU, SUBSTR(P_LOGIN, 1, 60), SYSDATE );
            /* o de-para 978 so fica ativo dentro desta transacao */
            UPDATE MEGA.CCS_TB_GFIN_BXC_DEPARA SET DEP_CH_ATIVO = 'S' WHERE DEP_IN_CODIGO = W_DEP978;
            MEGA.CCS_P_GFIN_BXC_REAL_X(W_LOG978, P.ORG_IN_CODIGO, W_DEP_CBA, W_DEP978, P_USU,
                SUBSTR('CHEQUE DEPOSITADO ' || W_BAN || ' ' || W_NUM || ' - ' || W_NOME || ' - DEVOLVIDO EM ' || TO_CHAR(B.CBA_DT_DATA, 'DD/MM/YYYY') || ' (GESTOR FINANCEIRO)', 1, 500));
            UPDATE MEGA.CCS_TB_GFIN_BXC_DEPARA SET DEP_CH_ATIVO = 'N' WHERE DEP_IN_CODIGO = W_DEP978;
            UPDATE MEGA.CCS_TB_GFIN_BXC_LOG SET LOG_ST_MENSAGEM = SUBSTR('978 do cheque devolvido ' || W_BAN || '/' || W_NUM || ' (log ' || P_LOG || ', reprocesso do deposito)', 1, 1500) WHERE LOG_IN_CODIGO = W_LOG978;
            W_DEPMSG := SUBSTR(CASE WHEN W_DEP_EST = 'S' THEN 'baixa do deposito ' || TO_CHAR(P.CBA_DT_DATA, 'DD/MM') || ' estornada (log ' || W_DEP_LOG || ': ' || W_DEPTITS || ' reabertos); '
                                    ELSE 'deposito ' || TO_CHAR(P.CBA_DT_DATA, 'DD/MM') || ' estava sem baixa; ' END
                               || '978 lancada em ' || TO_CHAR(P.CBA_DT_DATA, 'DD/MM/YYYY') || ' e conciliada com o deposito', 1, 500);
        EXCEPTION
            WHEN E_OCUPADO THEN RAISE_APPLICATION_ERROR(-20100, 'Linha do deposito ' || W_DEP_CBA || ' em uso por outro usuario no Mega.');
        END;
        /* === fim do passo 1b === */

        UPDATE MEGA.CCS_TB_GFIN_BXC_CHDEV
           SET CHD_IN_CBA_DEP = W_DEP_CBA, CHD_IN_LOG_DEP = W_DEP_LOG, CHD_CH_DEP_EST = NVL(W_DEP_EST, 'N'), CHD_IN_LOG_978 = W_LOG978,
               CHD_ST_DEP_MSG = SUBSTR(W_DEPMSG || ' (reprocesso ' || TO_CHAR(SYSDATE, 'DD/MM/YY') || ')', 1, 500)
         WHERE LOG_IN_CODIGO = P_LOG;
        UPDATE MEGA.CCS_TB_GFIN_BXC_LOG
           SET LOG_ST_MENSAGEM = SUBSTR(LOG_ST_MENSAGEM || '; [deposito reprocessado ' || TO_CHAR(SYSDATE, 'DD/MM/YY') || '] ' || W_DEPMSG, 1, 1500)
         WHERE LOG_IN_CODIGO = P_LOG;
        W_MSG := 'Cheque ' || W_BAN || '/' || W_NUM || ' (devolucao log ' || P_LOG || '): ' || W_DEPMSG || ' (978 log ' || W_LOG978 || ')';
        IF NVL(P_SIMULAR, 'S') = 'S' THEN
            ROLLBACK TO SP_CHDEV_DEP0; W_ST := 'S'; W_MSG := SUBSTR(W_MSG || '. Nada foi gravado.', 1, 1500);
        ELSE
            W_ST := 'B';
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            ROLLBACK TO SP_CHDEV_DEP0; W_ST := 'X';
            W_MSG := SUBSTR('Devolucao log ' || P_LOG || ': ' || REGEXP_REPLACE(SQLERRM, '^ORA-20100: ', ''), 1, 1500);
    END;
    /* simulacao e recusa deixam rastro pelo token (log sem acao-movimento); gravado deixa o rastro na CHDEV, no log da devolucao e no log da 978 */
    IF W_ST IN ('S', 'X') THEN
        SELECT MEGA.CCS_SEQ_GFIN_BXC_LOG.NEXTVAL INTO W_LOGC FROM DUAL;
        INSERT INTO MEGA.CCS_TB_GFIN_BXC_LOG ( LOG_IN_CODIGO, LOG_ST_TOKEN, LOG_CH_TIPO, LOG_CH_STATUS, LOG_CH_ORIGEM, ORG_IN_CODIGO, LOG_ST_CBAS, USU_IN_CODIGO, USU_ST_LOGIN, LOG_DT_INCLUSAO, LOG_ST_MENSAGEM )
        VALUES ( W_LOGC, P_TOKEN, 'A', W_ST, 'T', NVL(B.ORG_IN_CODIGO, 10), TO_CHAR(D.CBA_IN_SEQUENCIA), P_USU, SUBSTR(P_LOGIN, 1, 60), SYSDATE, W_MSG );
    END IF;
    COMMIT;
END CCS_P_GFIN_BXC_CHDEV_DEP;
/

-- 1) liga o passo do deposito para as proximas devolucoes
UPDATE MEGA.CCS_TB_GFIN_PARAM SET PARAM_RE_VALOR = 1, PARAM_DT_ALTERACAO = SYSDATE, PARAM_ST_USU = 'CCS SQL67 10/12'
 WHERE PARAM_ST_CHAVE = 'BXC_CHD_DEP';
COMMIT;
