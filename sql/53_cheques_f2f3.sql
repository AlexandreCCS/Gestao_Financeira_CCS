/* =====================================================================================================================
   [02/12/2026 - Alexandre Carvalho] GESTOR FINANCEIRO - CHEQUES NO GESTOR (Quality OCPDB493) - FASE 2 (baixa do contas a receber com
   cheque) e FASE 3 (pagamento do contas a pagar com cheque = repasse).
   MESMA ROTINA DO MEGA: MEGA.CCS_P_BAIXA_CHEQUE (RECEBER = acao 706 via P_BAIXA_CHEQUES_CRE, PAGAR = acao 705 forma CHP via
   P_BAIXA_CHEQUES_CPA_AD, conta 1100), a mesma que a tela do Mega, o Portal Varejo (CCS_P_VAR_BX_ROTA_X) e a Solicitacao Financeira
   (CCS_P_SOLFIN_BAIXA, Ronaldo 26/11) chamam. Ela NAO comita: o wrapper abaixo roda num SAVEPOINT (P_SIMULAR = 'S' desfaz tudo).
   Regras do Mega que continuam valendo: RECEBER sai na Data Pre do cheque (NVL(DATAPRE, DATA)); PAGAR exige titulo reconhecido
   (MOV_BO_TITRECONHECIDO = 'S') e sai na data informada (ou hoje); um numero de controle (CHEQR_IN_CTRLBAIXAREC/PAG) por baixa agrupada.
   Trava (plano F3): titulo a pagar com aliquota de PIS/COFINS/CSLL na fatura NAO e pago com cheque pelo Gestor (a rotina do Mega nao
   faz a retencao) - baixar pela tela do Mega ate a retencao entrar nessa rotina.
   SO ASCII. Blocos separados por "/". Deploy: agenda_30_11_a_06_12/mm49d_51_gf_deploy_sql.mjs. ROLLBACK: DROP das procedures
   CCS_P_GFIN_CHQ_BAIXA / _BAIXA_X, DROP TABLE CCS_TB_GFIN_CHQ_LOG_TIT, DROP SEQUENCE CCS_SEQ_GFIN_CHQ_LOG_TIT.
   ===================================================================================================================== */
CREATE TABLE MEGA.CCS_TB_GFIN_CHQ_LOG_TIT (
  LGT_IN_CODIGO        NUMBER        NOT NULL,
  LOG_IN_CODIGO        NUMBER        NOT NULL,
  CUS_IN_SEQUENCIA     NUMBER        NOT NULL,
  ORG_IN_CODIGO        NUMBER,
  FIL_IN_CODIGO        NUMBER,
  MOV_TAB_IN_CODIGO    NUMBER,
  MOV_SEQ_IN_CODIGO    NUMBER,
  MOV_IN_NUMLANCTO     NUMBER,
  MOV_ST_DOCUMENTO     VARCHAR2(30),
  MOV_ST_PARCELA       VARCHAR2(10),
  AGN_IN_CODIGO        NUMBER,
  LGT_RE_VALOR         NUMBER,
  LANCTO_BAIXA         NUMBER,
  ACAOM_IN_SEQUENCIA   NUMBER,
  CUSO_IN_CODIGO       NUMBER,
  LGT_CH_STATUS        CHAR(1)       DEFAULT 'B' NOT NULL,
  CONSTRAINT CCS_PK_GFIN_CHQ_LOG_TIT PRIMARY KEY (LGT_IN_CODIGO)
)
/
CREATE INDEX MEGA.CCS_IX_GFIN_CHQ_LOG_TIT_LOG ON MEGA.CCS_TB_GFIN_CHQ_LOG_TIT (LOG_IN_CODIGO)
/
CREATE INDEX MEGA.CCS_IX_GFIN_CHQ_LOG_TIT_SEQ ON MEGA.CCS_TB_GFIN_CHQ_LOG_TIT (CUS_IN_SEQUENCIA)
/
CREATE SEQUENCE MEGA.CCS_SEQ_GFIN_CHQ_LOG_TIT START WITH 1 INCREMENT BY 1 NOCACHE
/
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_CHQ_BAIXA_X (
    P_LOG    IN NUMBER,
    P_TIPO   IN VARCHAR2,
    P_ORG    IN NUMBER,
    P_FIL    IN NUMBER,
    P_DATA   IN DATE,
    P_ITENS  IN VARCHAR2,
    P_USU    IN NUMBER
) IS
    /* [02/12/2026 - Alexandre Carvalho] NUCLEO (nao comita). P_TIPO: R = baixa do contas a receber (706) | P = pagamento do contas a
       pagar (705 CHP). P_ITENS = 'seq_cheque:tab:mov_seq:lancto:valor;...' (ate 100). Um unico numero de controle para o grupo.
       Grava cada titulo em CCS_TB_GFIN_CHQ_LOG_TIT com o lancamento da baixa (MOV_IN_NUMLANCTO_REF da ocorrencia) e o ACAOM.
       Erro de regra = RAISE -20100 (o wrapper desfaz tudo e registra). */
    TYPE R_IT IS RECORD (SEQ NUMBER, TAB NUMBER, MSEQ NUMBER, LANC NUMBER, VALOR NUMBER, ORG NUMBER, FIL NUMBER, DOC VARCHAR2(30), PARC VARCHAR2(10), AGN NUMBER);
    TYPE T_IT IS TABLE OF R_IT INDEX BY PLS_INTEGER;
    ITS T_IT;
    W_N NUMBER := 0; W_TOK VARCHAR2(200); W_I NUMBER;
    W_CTRL NUMBER; W_TOTAL NUMBER := 0; W_QT NUMBER := 0;
    W_SALDO NUMBER; W_ST CHAR(1); W_SOMA NUMBER; W_FIL NUMBER; W_ORGC NUMBER; W_NUM VARCHAR2(32);
    W_TITULO_ORG NUMBER; W_TITULO_FIL NUMBER; W_TITULO_SALDO NUMBER; W_DOC VARCHAR2(30); W_PARC VARCHAR2(10); W_AGN NUMBER; W_RECON VARCHAR2(1); W_ALIQ NUMBER;
    W_OCO NUMBER; W_REF NUMBER; W_ACAOM NUMBER; W_DET VARCHAR2(2000);
BEGIN
    IF P_TIPO NOT IN ('R', 'P') THEN RAISE_APPLICATION_ERROR(-20100, 'Tipo invalido (R = receber, P = pagar).'); END IF;
    /* 1. parse */
    W_I := 1;
    LOOP
        W_TOK := REGEXP_SUBSTR(P_ITENS, '[^;]+', 1, W_I);
        EXIT WHEN W_TOK IS NULL;
        W_N := W_N + 1;
        IF W_N > 100 THEN RAISE_APPLICATION_ERROR(-20100, 'No maximo 100 itens por baixa.'); END IF;
        ITS(W_N).SEQ   := TO_NUMBER(REGEXP_SUBSTR(W_TOK, '[^:]+', 1, 1));
        ITS(W_N).TAB   := TO_NUMBER(REGEXP_SUBSTR(W_TOK, '[^:]+', 1, 2));
        ITS(W_N).MSEQ  := TO_NUMBER(REGEXP_SUBSTR(W_TOK, '[^:]+', 1, 3));
        ITS(W_N).LANC  := TO_NUMBER(REGEXP_SUBSTR(W_TOK, '[^:]+', 1, 4));
        /* valor vem com ponto decimal da API; a sessao do gateway usa NLS com virgula - por isso o formato e o NLS explicitos */
        ITS(W_N).VALOR := ROUND(TO_NUMBER(REPLACE(REGEXP_SUBSTR(W_TOK, '[^:]+', 1, 5), ',', '.'), 'FM999999999990D9999', 'NLS_NUMERIC_CHARACTERS=''.,'''), 2);
        IF ITS(W_N).SEQ IS NULL OR ITS(W_N).LANC IS NULL OR NVL(ITS(W_N).VALOR, 0) <= 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Item ' || W_N || ' invalido (cheque, lancamento e valor sao obrigatorios).'); END IF;
        W_I := W_I + 1;
    END LOOP;
    IF W_N = 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Nenhum item informado.'); END IF;
    /* 2. valida cheques: existem, status B, mesma org, saldo suficiente para a soma dos itens daquele cheque */
    FOR I IN 1 .. W_N LOOP
        BEGIN
            SELECT CHEQR_CH_STATUS, ORG_IN_CODIGO, FIL_IN_CODIGO, TRIM(CHEQR_IN_NUMEROCHEQUE), CASE WHEN P_TIPO = 'R' THEN NVL(CHEQR_RE_SALDOREC, 0) ELSE NVL(CHEQR_RE_SALDOPAG, 0) END
              INTO W_ST, W_ORGC, W_FIL, W_NUM, W_SALDO
              FROM MEGA.CUS_FIN_CHEQUESCRE WHERE CUS_IN_SEQUENCIA = ITS(I).SEQ FOR UPDATE;
        EXCEPTION WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || ITS(I).SEQ || ' nao encontrado.');
        END;
        IF W_ST <> 'B' THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || W_NUM || ' (seq ' || ITS(I).SEQ || ') esta devolvido (status D).'); END IF;
        IF W_ORGC <> P_ORG THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || W_NUM || ' e da organizacao ' || W_ORGC || ', nao da ' || P_ORG || '.'); END IF;
        SELECT COUNT(*) INTO W_I FROM MEGA.CCS_TB_GFIN_CHQ_EXT E WHERE E.CUS_IN_SEQUENCIA = ITS(I).SEQ AND E.LOTE_IN_CODIGO IS NOT NULL;
        IF W_I > 0 AND P_TIPO = 'P' THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || W_NUM || ' ja esta em lote de deposito: desfaca o lote antes de repassar.'); END IF;
        W_SOMA := 0;
        FOR J IN 1 .. W_N LOOP IF ITS(J).SEQ = ITS(I).SEQ THEN W_SOMA := W_SOMA + ITS(J).VALOR; END IF; END LOOP;
        IF W_SOMA > W_SALDO + 0.005 THEN
            RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || W_NUM || ': ' || CASE WHEN P_TIPO = 'R' THEN 'saldo a receber' ELSE 'saldo a pagar' END || ' R$ ' || TO_CHAR(W_SALDO, 'FM999G999G990D00') || ' menor que o usado R$ ' || TO_CHAR(W_SOMA, 'FM999G999G990D00') || '.');
        END IF;
    END LOOP;
    /* 3. valida titulos: existem, saldo suficiente para a soma dos itens daquele titulo; pagar = reconhecido e sem retencao PCC */
    FOR I IN 1 .. W_N LOOP
        BEGIN
            IF P_TIPO = 'R' THEN
                SELECT A.ORG_IN_CODIGO, A.FIL_IN_CODIGO, NVL(A.SALDO_EM_ABERTO, 0), A.MOV_ST_DOCUMENTO, A.MOV_ST_PARCELA, A.AGN_IN_CODIGO, 'S', 0
                  INTO W_TITULO_ORG, W_TITULO_FIL, W_TITULO_SALDO, W_DOC, W_PARC, W_AGN, W_RECON, W_ALIQ
                  FROM MEGA.FIN_VW_CONTASRECEBER A
                 WHERE A.MOV_IN_NUMLANCTO = ITS(I).LANC AND A.MOV_TAB_IN_CODIGO = NVL(ITS(I).TAB, A.MOV_TAB_IN_CODIGO) AND A.MOV_SEQ_IN_CODIGO = NVL(ITS(I).MSEQ, A.MOV_SEQ_IN_CODIGO)
                   AND NVL(A.SALDO_EM_ABERTO, 0) > 0 AND ROWNUM = 1;
            ELSE
                SELECT A.ORG_IN_CODIGO, A.FIL_IN_CODIGO, NVL(A.SALDO_EM_ABERTO, 0), A.MOV_ST_DOCUMENTO, A.MOV_ST_PARCELA, A.AGN_IN_CODIGO, NVL(A.MOV_BO_TITRECONHECIDO, 'N'),
                       (SELECT NVL(SUM(NVL(F.FPA_RE_ALIQUOTAPIS, 0) + NVL(F.FPA_RE_ALIQUOTACOFINS, 0) + NVL(F.FPA_RE_ALIQUOTACSLL, 0)), 0)
                          FROM MEGA.FIN_CONTASPAGAR C, MEGA.FIN_FATURAPAGAR F
                         WHERE C.ORG_IN_CODIGO = A.ORG_IN_CODIGO AND C.MOV_TAB_IN_CODIGO = A.MOV_TAB_IN_CODIGO AND C.MOV_SEQ_IN_CODIGO = A.MOV_SEQ_IN_CODIGO AND C.MOV_IN_NUMLANCTO = A.MOV_IN_NUMLANCTO
                           AND F.ORG_TAB_IN_CODIGO = C.ORG_TAB_IN_CODIGO AND F.ORG_PAD_IN_CODIGO = C.ORG_PAD_IN_CODIGO AND F.ORG_IN_CODIGO = C.ORG_IN_CODIGO AND F.ORG_TAU_ST_CODIGO = C.ORG_TAU_ST_CODIGO
                           AND F.AGN_TAB_IN_CODIGO = C.AGN_TAB_IN_CODIGO AND F.AGN_PAD_IN_CODIGO = C.AGN_PAD_IN_CODIGO AND F.AGN_IN_CODIGO = C.AGN_IN_CODIGO AND F.AGN_TAU_ST_CODIGO = C.AGN_TAU_ST_CODIGO
                           AND F.FPA_TPD_ST_CODIGO = C.FPA_TPD_ST_CODIGO AND F.SER_TAB_IN_CODIGO = C.SER_TAB_IN_CODIGO AND F.SER_ST_CODIGO = C.SER_ST_CODIGO AND F.SER_IN_SEQUENCIA = C.SER_IN_SEQUENCIA
                           AND F.FPA_IN_NUMERO = C.FPA_IN_NUMERO AND F.FPA_IN_CONTADOR = C.FPA_IN_CONTADOR)
                  INTO W_TITULO_ORG, W_TITULO_FIL, W_TITULO_SALDO, W_DOC, W_PARC, W_AGN, W_RECON, W_ALIQ
                  FROM MEGA.FIN_VW_CONTASPAGAR A
                 WHERE A.MOV_IN_NUMLANCTO = ITS(I).LANC AND A.MOV_TAB_IN_CODIGO = NVL(ITS(I).TAB, A.MOV_TAB_IN_CODIGO) AND A.MOV_SEQ_IN_CODIGO = NVL(ITS(I).MSEQ, A.MOV_SEQ_IN_CODIGO)
                   AND NVL(A.SALDO_EM_ABERTO, 0) > 0 AND ROWNUM = 1;
            END IF;
        EXCEPTION WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Titulo (lancamento ' || ITS(I).LANC || ') nao encontrado com saldo em aberto.');
        END;
        ITS(I).ORG := W_TITULO_ORG; ITS(I).FIL := W_TITULO_FIL; ITS(I).DOC := W_DOC; ITS(I).PARC := W_PARC; ITS(I).AGN := W_AGN;
        IF P_TIPO = 'P' AND W_RECON <> 'S' THEN RAISE_APPLICATION_ERROR(-20100, 'Titulo ' || W_DOC || '-' || W_PARC || ' ainda nao foi aprovado (reconhecido): nao pode ser pago.'); END IF;
        IF P_TIPO = 'P' AND W_ALIQ > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Titulo ' || W_DOC || '-' || W_PARC || ' tem retencao de PIS/COFINS/CSLL: pague pela tela do Mega (a rotina de cheque nao faz a retencao).'); END IF;
        W_SOMA := 0;
        FOR J IN 1 .. W_N LOOP IF ITS(J).LANC = ITS(I).LANC AND NVL(ITS(J).MSEQ, -1) = NVL(ITS(I).MSEQ, -1) THEN W_SOMA := W_SOMA + ITS(J).VALOR; END IF; END LOOP;
        IF W_SOMA > W_TITULO_SALDO + 0.005 THEN RAISE_APPLICATION_ERROR(-20100, 'Titulo ' || W_DOC || '-' || W_PARC || ': saldo R$ ' || TO_CHAR(W_TITULO_SALDO, 'FM999G999G990D00') || ' menor que o usado R$ ' || TO_CHAR(W_SOMA, 'FM999G999G990D00') || '.'); END IF;
    END LOOP;
    /* 4. numero de controle da baixa agrupada (igual Portal Varejo / tela do Mega) */
    IF P_TIPO = 'R' THEN SELECT NVL(MAX(O.CHEQR_IN_CTRLBAIXAREC), 0) + 1 INTO W_CTRL FROM MEGA.CUS_FIN_CHEQUESCRE_OCO O;
    ELSE                 SELECT NVL(MAX(O.CHEQR_IN_CTRLBAIXAPAG), 0) + 1 INTO W_CTRL FROM MEGA.CUS_FIN_CHEQUESCRE_OCO O;
    END IF;
    /* 5. baixa pela rotina do Mega, item a item */
    FOR I IN 1 .. W_N LOOP
        SELECT NVL(MAX(CUSO_IN_CODIGO), 0) INTO W_OCO FROM MEGA.CUS_FIN_CHEQUESCRE_OCO;
        MEGA.CCS_P_BAIXA_CHEQUE(53, 1, P_ORG, 'G', P_FIL, ITS(I).SEQ, ITS(I).VALOR, CASE WHEN P_TIPO = 'R' THEN 'RECEBER' ELSE 'PAGAR' END, P_USU, 'GESTOR FINANCEIRO',
                                ITS(I).LANC, ITS(I).TAB, ITS(I).MSEQ, W_CTRL, CASE WHEN P_TIPO = 'P' THEN NVL(TRUNC(P_DATA), TRUNC(SYSDATE)) END);
        SELECT MAX(O.CUSO_IN_CODIGO), MAX(O.MOV_IN_NUMLANCTO_REF) INTO W_OCO, W_REF
          FROM MEGA.CUS_FIN_CHEQUESCRE_OCO O WHERE O.CUS_IN_SEQUENCIA = ITS(I).SEQ AND O.CUSO_IN_CODIGO > W_OCO;
        W_ACAOM := NULL;
        IF W_REF IS NOT NULL THEN
            SELECT MAX(M.ACAOM_IN_SEQUENCIA) INTO W_ACAOM FROM MEGA.FIN_MOVIMENTO M WHERE M.ORG_IN_CODIGO = ITS(I).ORG AND M.MOV_TAB_IN_CODIGO = 352 AND M.MOV_IN_NUMLANCTO = W_REF;
        END IF;
        INSERT INTO MEGA.CCS_TB_GFIN_CHQ_LOG_TIT (LGT_IN_CODIGO, LOG_IN_CODIGO, CUS_IN_SEQUENCIA, ORG_IN_CODIGO, FIL_IN_CODIGO, MOV_TAB_IN_CODIGO, MOV_SEQ_IN_CODIGO, MOV_IN_NUMLANCTO,
                                                  MOV_ST_DOCUMENTO, MOV_ST_PARCELA, AGN_IN_CODIGO, LGT_RE_VALOR, LANCTO_BAIXA, ACAOM_IN_SEQUENCIA, CUSO_IN_CODIGO, LGT_CH_STATUS)
        VALUES (MEGA.CCS_SEQ_GFIN_CHQ_LOG_TIT.NEXTVAL, P_LOG, ITS(I).SEQ, ITS(I).ORG, ITS(I).FIL, ITS(I).TAB, ITS(I).MSEQ, ITS(I).LANC,
                ITS(I).DOC, ITS(I).PARC, ITS(I).AGN, ITS(I).VALOR, W_REF, W_ACAOM, W_OCO, 'B');
        W_TOTAL := W_TOTAL + ITS(I).VALOR; W_QT := W_QT + 1;
        W_DET := SUBSTR(W_DET || CASE WHEN W_DET IS NOT NULL THEN ' | ' END || 'chq ' || ITS(I).SEQ || ' > ' || ITS(I).DOC || '-' || ITS(I).PARC || ' R$ ' || TO_CHAR(ITS(I).VALOR, 'FM999G999G990D00') || ' (baixa ' || W_REF || ')', 1, 2000);
    END LOOP;
    UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_RE_VALOR = W_TOTAL, CHEQR_IN_CTRLBAIXA = W_CTRL, LOG_ST_DETALHE = W_DET, ORG_IN_CODIGO = P_ORG, FIL_IN_CODIGO = P_FIL WHERE LOG_IN_CODIGO = P_LOG;
END CCS_P_GFIN_CHQ_BAIXA_X;
/
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_CHQ_BAIXA (
    P_TOKEN   IN VARCHAR2,
    P_TIPO    IN VARCHAR2,
    P_ORG     IN NUMBER,
    P_FIL     IN NUMBER,
    P_DATA    IN DATE,
    P_ITENS   IN VARCHAR2,
    P_USU     IN NUMBER,
    P_LOGIN   IN VARCHAR2,
    P_SIMULAR IN VARCHAR2 DEFAULT 'N'
) IS
    /* [02/12/2026 - Alexandre Carvalho] O QUE A API CHAMA. Abre o log (acao BAIXA_CR ou PAGA_CP), roda o nucleo num SAVEPOINT e registra:
       B = gravado | S = simulado (nada gravado) | X = recusado. Nunca propaga erro de regra. */
    W_LOG NUMBER; W_ST CHAR(1); W_MSG VARCHAR2(1500); W_QT NUMBER; W_TOT NUMBER;
BEGIN
    MEGA.CCS_P_GFIN_CHQ_LOGA(P_TOKEN, CASE WHEN P_TIPO = 'R' THEN 'BAIXA_CR' ELSE 'PAGA_CP' END, NULL, P_ORG, P_FIL, NULL, SUBSTR(P_ITENS, 1, 2000), P_USU, P_LOGIN, W_LOG);
    SAVEPOINT SP_GFIN_CHQ_BX;
    BEGIN
        MEGA.CCS_P_GFIN_CHQ_BAIXA_X(W_LOG, P_TIPO, P_ORG, P_FIL, P_DATA, P_ITENS, P_USU);
        SELECT COUNT(*), NVL(SUM(LGT_RE_VALOR), 0) INTO W_QT, W_TOT FROM MEGA.CCS_TB_GFIN_CHQ_LOG_TIT WHERE LOG_IN_CODIGO = W_LOG;
        IF NVL(P_SIMULAR, 'N') = 'S' THEN
            W_MSG := 'Simulacao sem erro: ' || W_QT || ' titulo(s), R$ ' || TO_CHAR(W_TOT, 'FM999G999G990D00') || CASE WHEN P_TIPO = 'R' THEN ' baixados com cheque' ELSE ' pagos com cheque' END || '. Nada foi gravado.';
            ROLLBACK TO SP_GFIN_CHQ_BX;
            W_ST := 'S';
        ELSE
            W_ST := 'B'; W_MSG := W_QT || ' titulo(s), R$ ' || TO_CHAR(W_TOT, 'FM999G999G990D00') || CASE WHEN P_TIPO = 'R' THEN ' baixados com cheque.' ELSE ' pagos com cheque.' END;
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            W_MSG := SUBSTR(REGEXP_REPLACE(REGEXP_REPLACE(SQLERRM, '^ORA-2010[0-9]: ', ''), '^ORA-20000: (ORA-20000: )?', ''), 1, 1500);
            /* P_BAIXA_CHEQUES_CRE/CPA_AD fazem ROLLBACK no proprio handler de erro (e gravam CCS_TB_SINC_ERROS): o savepoint some e a
               linha de log junto. Nesse caso desfaz tudo e abre o log de novo, so para registrar a recusa. */
            BEGIN
                ROLLBACK TO SP_GFIN_CHQ_BX;
            EXCEPTION WHEN OTHERS THEN
                ROLLBACK;
                MEGA.CCS_P_GFIN_CHQ_LOGA(P_TOKEN, CASE WHEN P_TIPO = 'R' THEN 'BAIXA_CR' ELSE 'PAGA_CP' END, NULL, P_ORG, P_FIL, NULL, SUBSTR(P_ITENS, 1, 2000), P_USU, P_LOGIN, W_LOG);
            END;
            W_ST := 'X';
    END;
    UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_CH_STATUS = W_ST, LOG_ST_MENSAGEM = W_MSG WHERE LOG_IN_CODIGO = W_LOG;
    COMMIT;
END CCS_P_GFIN_CHQ_BAIXA;
/
