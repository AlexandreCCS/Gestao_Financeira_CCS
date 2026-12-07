/* =====================================================================================================================
   [04/12/2026 - Alexandre Carvalho] GESTOR FINANCEIRO - CHEQUES: data da baixa do PAGAR (repasse) automatica e travada.
   Pedido: "a data de baixa nao deixar o usuario alterar": baixa ate a Data Pre do cheque = Data Pre; depois dela = hoje
   (ex.: pre 01/12, baixa em 03/12 -> 03/12). O contas a pagar e baixado com essa mesma data. Calculada POR CHEQUE no banco,
   P_DATA da tela passa a ser ignorado no pagar. So muda CCS_P_GFIN_CHQ_BAIXA_X (sql/53). Receber nao muda.
   ROLLBACK: recriar do backup CCS_TB_BKP_CHQBX_SRC_04122026 (= sql/53). SO ASCII.
   ===================================================================================================================== */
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
       Erro de regra = RAISE -20100 (o wrapper desfaz tudo e registra).
       [04/12/2026 - Alexandre Carvalho] PAGAR: a data da baixa NAO vem mais da tela (P_DATA e ignorado). Por cheque:
       baixa ate a Data Pre (hoje <= Data Pre) = Data Pre; depois dela = hoje. Ou seja GREATEST(hoje, Data Pre). A AP sai com
       essa mesma data (PDATA_BAIXA de CCS_P_BAIXA_CHEQUE). Sem Data Pre usa a data do cheque, como CCS_P_BAIXA_CHEQUE. */
    TYPE R_IT IS RECORD (SEQ NUMBER, TAB NUMBER, MSEQ NUMBER, LANC NUMBER, VALOR NUMBER, ORG NUMBER, FIL NUMBER, DOC VARCHAR2(30), PARC VARCHAR2(10), AGN NUMBER, DTB DATE);
    TYPE T_IT IS TABLE OF R_IT INDEX BY PLS_INTEGER;
    ITS T_IT;
    W_N NUMBER := 0; W_TOK VARCHAR2(200); W_I NUMBER;
    W_CTRL NUMBER; W_TOTAL NUMBER := 0; W_QT NUMBER := 0;
    W_SALDO NUMBER; W_ST CHAR(1); W_SOMA NUMBER; W_FIL NUMBER; W_ORGC NUMBER; W_NUM VARCHAR2(32);
    W_TITULO_ORG NUMBER; W_TITULO_FIL NUMBER; W_TITULO_SALDO NUMBER; W_DOC VARCHAR2(30); W_PARC VARCHAR2(10); W_AGN NUMBER; W_RECON VARCHAR2(1); W_ALIQ NUMBER;
    W_OCO NUMBER; W_REF NUMBER; W_ACAOM NUMBER; W_DET VARCHAR2(2000); W_DTB DATE;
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
            SELECT CHEQR_CH_STATUS, ORG_IN_CODIGO, FIL_IN_CODIGO, TRIM(CHEQR_IN_NUMEROCHEQUE), CASE WHEN P_TIPO = 'R' THEN NVL(CHEQR_RE_SALDOREC, 0) ELSE NVL(CHEQR_RE_SALDOPAG, 0) END,
                   GREATEST(TRUNC(SYSDATE), TRUNC(NVL(CHEQR_DT_DATAPRE, CHEQR_DT_DATA)))
              INTO W_ST, W_ORGC, W_FIL, W_NUM, W_SALDO, W_DTB
              FROM MEGA.CUS_FIN_CHEQUESCRE WHERE CUS_IN_SEQUENCIA = ITS(I).SEQ FOR UPDATE;
        EXCEPTION WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || ITS(I).SEQ || ' nao encontrado.');
        END;
        IF W_ST <> 'B' THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || W_NUM || ' (seq ' || ITS(I).SEQ || ') esta devolvido (status D).'); END IF;
        IF W_ORGC <> P_ORG THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || W_NUM || ' e da organizacao ' || W_ORGC || ', nao da ' || P_ORG || '.'); END IF;
        ITS(I).DTB := W_DTB;   /* [04/12/2026] data da baixa do PAGAR = GREATEST(hoje, Data Pre do cheque) */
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
                                ITS(I).LANC, ITS(I).TAB, ITS(I).MSEQ, W_CTRL, CASE WHEN P_TIPO = 'P' THEN ITS(I).DTB END);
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
        W_DET := SUBSTR(W_DET || CASE WHEN W_DET IS NOT NULL THEN ' | ' END || 'chq ' || ITS(I).SEQ || ' > ' || ITS(I).DOC || '-' || ITS(I).PARC || ' R$ ' || TO_CHAR(ITS(I).VALOR, 'FM999G999G990D00') || ' (baixa ' || W_REF || CASE WHEN P_TIPO = 'P' THEN ' em ' || TO_CHAR(ITS(I).DTB, 'DD/MM/YYYY') END || ')', 1, 2000);
    END LOOP;
    UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_RE_VALOR = W_TOTAL, CHEQR_IN_CTRLBAIXA = W_CTRL, LOG_ST_DETALHE = W_DET, ORG_IN_CODIGO = P_ORG, FIL_IN_CODIGO = P_FIL WHERE LOG_IN_CODIGO = P_LOG;
END CCS_P_GFIN_CHQ_BAIXA_X;
/
