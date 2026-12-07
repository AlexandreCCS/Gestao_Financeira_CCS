/* =====================================================================================================================
   [07/12/2026 - Alexandre Carvalho, macmini] GESTOR FINANCEIRO - CHEQUES F5: DEVOLUCAO ESTORNA REPASSE DE ADIANTAMENTO.
   Contem o sql/65 (repasse em outra organizacao) e acrescenta: repasse que e BAIXA DE PROVISAO DE ADIANTAMENTO (titulo incluido com
   acao de provisao de adiantamento, ex.: 508; a CCS_P_BAIXA_CHEQUE chama a P_BAIXA_CHEQUES_CPA_AD) passa a ser estornado na devolucao.
   Essa baixa e UMA acao-mov com 3 movimentos: MVFIN do cheque (CHP, conta 1100, "NUMERO DO CHEQUE:"), MVCPA/BAIXAADI (acao 513, baixa a
   provisao) e MVFIN/ADIANT (o adiantamento ao fornecedor). Pedido do Alexandre (cheque 0712, seq 8690): "quando baixo o adiantamento,
   preciso desfazer ele com a devolucao tambem" / "nao esquece que tem que excluir o movimento financeiro de adiantamento".
   Apaga os 3 movimentos (+ MOVFIN, classes, CC, projeto, referencias ADIANT/BAIXAADI, FIN_CHEQUES CHP + FIN_CHEQUESBAIXAS) e a acao-mov,
   e recalcula o saldo da provisao (F_ATUALIZASALDODOCUMENTO). Travas: nao contabilizado, nao conciliado, exatamente esses 3 movimentos,
   e NENHUMA referencia de fora apontando para eles. Qualquer recusa desfaz tudo.
   ADIANTAMENTO JA USADO (pedido do Alexandre: "quando esse adiantamento ja foi usado para baixar outra coisa tambem temos que reabrir,
   deixando no log os numeros e informacoes (ap, cr e filial)"): cada uso e uma acao-mov 511 com MVCPA DESCADI (desconto de adiantamento
   na duplicata paga) + MVCPA AMORTADI (amortizacao do adiantamento). Medido em 07/12 nos adiantamentos de cheque: 1.065 usos assim
   (260 nao contabilizados) e 7 em que a duplicata foi lancada e paga com varios adiantamentos na mesma acao-mov (recusa). O uso e apagado
   (2 movimentos + classes/CC/projeto/referencias + acao-mov) e a duplicata paga com o adiantamento e reaberta (saldo recalculado,
   observacao no titulo). Uso contabilizado ou misturado com outros movimentos: recusa e manda estornar pelo Mega.
   LOG: CR, AP (numero CPA_IN_AP), documento-parcela, filial, org, valor e saldo de tudo que foi reaberto (mensagem, DEV_ST_TITULOS,
   LOG_ST_DETALHE e WhatsApp).
   Depois do 64/65. Reaplicar 55/56/64/65 depois deste apaga a correcao. SO ASCII. ROLLBACK: CCS_TB_BKP_CHQDEV_SRC_07122026 (fonte do 64).
   ===================================================================================================================== */
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_CHQ_DEVOLUCAO (
    P_TOKEN     IN VARCHAR2,
    P_SEQ       IN NUMBER,
    P_DATA      IN DATE,
    P_ALINEA    IN VARCHAR2,
    P_ACAO      IN VARCHAR2,
    P_NOVA_PRE  IN DATE,
    P_OBS       IN VARCHAR2,
    P_USU       IN NUMBER,
    P_LOGIN     IN VARCHAR2,
    P_SIMULAR   IN VARCHAR2 DEFAULT 'N',
    P_REABRE_PAG IN VARCHAR2 DEFAULT 'N'   -- [03/12/2026] S = na acao A estorna tambem o repasse (baixa 705) e reabre a duplicata do fornecedor
) IS
    C_ORG_TAB CONSTANT NUMBER := 53; C_ORG_PAD CONSTANT NUMBER := 1; C_ORG_TAU CONSTANT VARCHAR2(3) := 'G'; C_MOV_TAB CONSTANT NUMBER := 352;
    W_LOG NUMBER; W_ST CHAR(1); W_MSG VARCHAR2(8000); W_DEV NUMBER; W_N NUMBER; W_SALDO NUMBER;   -- [2026-12-07] W_MSG/W_DET/W_ZMSG em 8000: as listas somadas passavam de 1500/2000/4000 (ORA-06502); corta so ao gravar
    CH MEGA.CUS_FIN_CHEQUESCRE%ROWTYPE; W_APRES NUMBER; W_LOTE NUMBER; W_NUM VARCHAR2(32); W_ALI VARCHAR2(5) := SUBSTR(TRIM(P_ALINEA), 1, 5);
    W_DATA DATE := NVL(TRUNC(P_DATA), TRUNC(SYSDATE)); W_ACAO CHAR(1) := SUBSTR(NVL(P_ACAO, 'N'), 1, 1);
    W_NREAB NUMBER := 0; W_VREAB NUMBER := 0; W_TITS VARCHAR2(2000); W_PUL VARCHAR2(1000); W_NPAG NUMBER := 0; W_DET VARCHAR2(8000);
    W_USU_MEGA NUMBER := CASE WHEN P_USU BETWEEN 1 AND 999 THEN P_USU END;
    /* [03/12/2026] reabertura do contas a pagar (repasse) + aviso no WhatsApp */
    W_PAG CHAR(1) := CASE WHEN UPPER(SUBSTR(NVL(P_REABRE_PAG, 'N'), 1, 1)) = 'S' THEN 'S' ELSE 'N' END;
    W_NREABP NUMBER := 0; W_VREABP NUMBER := 0; W_TITSP VARCHAR2(2000); W_ZCR VARCHAR2(1500); W_ZCP VARCHAR2(1500);
    W_NREABU NUMBER := 0; W_VREABU NUMBER := 0; W_TITSU VARCHAR2(2000);   -- [07/12/2026 sql/66] duplicatas pagas com o adiantamento do cheque e reabertas
    W_ZAP NUMBER; W_ZMSG VARCHAR2(8000); W_ZLISTA NUMBER; W_ZLIGA NUMBER; W_AGN_NOME VARCHAR2(150);
    /* [2026-12-07 - RONALDO FAJAN] comissao efetivada estornada na reabertura (contra-lancamento negativo TLC 20) */
    W_NCOM NUMBER := 0; W_VCOM NUMBER := 0; W_COMS VARCHAR2(1500);
    E_OCUPADO EXCEPTION; PRAGMA EXCEPTION_INIT(E_OCUPADO, -54);
    FUNCTION VAL(P_V NUMBER) RETURN VARCHAR2 IS BEGIN RETURN TO_CHAR(P_V, 'FM999G999G990D00', 'NLS_NUMERIC_CHARACTERS='',.'''); END;
    /* [07/12/2026 sql/66] numero da AP como a tela do Mega mostra (FIN_CONTASPAGAR.CPA_IN_AP) */
    FUNCTION AP_DE(P_ORG NUMBER, P_SEQ NUMBER, P_L NUMBER) RETURN VARCHAR2 IS W NUMBER;
    BEGIN SELECT MAX(P.CPA_IN_AP) INTO W FROM MEGA.FIN_CONTASPAGAR P WHERE P.ORG_IN_CODIGO = P_ORG AND P.MOV_TAB_IN_CODIGO = 352 AND P.MOV_SEQ_IN_CODIGO = P_SEQ AND P.MOV_IN_NUMLANCTO = P_L;
          RETURN NVL(TO_CHAR(W), '?'); END;
    PROCEDURE DESATUALIZA(R MEGA.FIN_MOVIMENTO%ROWTYPE) IS
    BEGIN
        FIN_PCK_MOVIMENTO.REFAZENDOFIN := 'S'; FIN_PCK_MOVIMENTO.REFAZENDOORC := 'N'; FIN_PCK_MOVIMENTO.ORCREFAZ := 0;
        FIN_PCK_MOVIMENTO.P_DESATUALIZAMOVIMENTO(
            PMOV_DT_DATADOCTO => R.MOV_DT_DATADOCTO, PMOV_DT_ENTRADA => R.MOV_DT_ENTRADA, PMOV_DT_VENCTO => R.MOV_DT_VENCTO,
            PMOV_DT_PRORROGADO => R.MOV_DT_PRORROGADO, PMOV_DT_ORCAMENTO => R.MOV_DT_ORCAMENTO,
            PMOV_TAB_IN_CODIGO => R.MOV_TAB_IN_CODIGO, PMOV_SEQ_IN_CODIGO => R.MOV_SEQ_IN_CODIGO, PMOV_IN_NUMLANCTO => R.MOV_IN_NUMLANCTO,
            PBAN_IN_NUMERO => 0, PIND_IN_CODIGOMOE => 0, PORG_IN_CODIGO => R.ORG_IN_CODIGO, PFIL_IN_CODIGO => R.FIL_IN_CODIGO,
            PAGN_TAB_IN_CODIGO => R.AGN_TAB_IN_CODIGO, PAGN_PAD_IN_CODIGO => R.AGN_PAD_IN_CODIGO, PAGN_IN_CODIGO => R.AGN_IN_CODIGO,
            PAGN_TAU_ST_CODIGO => R.AGN_TAU_ST_CODIGO, PMOV_BO_PREVISAO => 'N', PTREF_ST_CODIGO => R.TREF_ST_CODIGO,
            PMOV_CH_ORIGEM => R.MOV_CH_ORIGEM, PMOV_CH_NATUREZA => R.MOV_CH_NATUREZA,
            PMOV_RE_VALOR => R.MOV_RE_VALOR, PMOV_RE_VALORMOE => R.MOV_RE_VALORMOE,
            PUPDATEKIND => 'D', PMOV_CH_SITUACAO => R.MOV_CH_SITUACAO, PUSU_IN_ALTERACAO => P_USU,
            PACAOM_IN_SEQUENCIA => R.ACAOM_IN_SEQUENCIA, PMARCAPARACONTABILIZAR => 'N');
    END;
BEGIN
    MEGA.CCS_P_GFIN_CHQ_LOGA(P_TOKEN, CASE W_ACAO WHEN 'R' THEN 'REAPRESENTA' WHEN 'A' THEN 'REABRE_CR' ELSE 'DEVOLUCAO' END, P_SEQ, NULL, NULL, NULL,
        'data=' || TO_CHAR(W_DATA, 'DD/MM/YYYY') || ' alinea=' || W_ALI || ' acao=' || W_ACAO || ' nova_pre=' || TO_CHAR(P_NOVA_PRE, 'DD/MM/YYYY') || ' obs=' || SUBSTR(P_OBS, 1, 300) || ' reabre_pag=' || W_PAG, P_USU, P_LOGIN, W_LOG);
    SAVEPOINT SP_GFIN_CHQ_DEV;
    BEGIN
        IF W_ACAO NOT IN ('N', 'R', 'A') THEN RAISE_APPLICATION_ERROR(-20100, 'Acao invalida (N registrar, R reapresentar, A reabrir contas a receber).'); END IF;
        IF W_ALI IS NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Informe a alinea (motivo) da devolucao.'); END IF;
        IF W_DATA > TRUNC(SYSDATE) THEN RAISE_APPLICATION_ERROR(-20100, 'Data da devolucao nao pode ser futura.'); END IF;
        BEGIN
            SELECT * INTO CH FROM MEGA.CUS_FIN_CHEQUESCRE WHERE CUS_IN_SEQUENCIA = P_SEQ FOR UPDATE NOWAIT;
        EXCEPTION
            WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || P_SEQ || ' nao encontrado.');
            WHEN E_OCUPADO THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || P_SEQ || ' em uso por outro usuario no Mega.');
        END;
        W_NUM := TRIM(CH.CHEQR_IN_NUMEROCHEQUE);
        SELECT NVL(MAX(E.CHQ_IN_APRESENT), 1), MAX(E.LOTE_IN_CODIGO) INTO W_APRES, W_LOTE FROM MEGA.CCS_TB_GFIN_CHQ_EXT E WHERE E.CUS_IN_SEQUENCIA = P_SEQ;
        IF W_ACAO = 'R' THEN
            IF W_ALI IN ('12', '13', '14', '25', '28') THEN RAISE_APPLICATION_ERROR(-20100, 'Alinea ' || W_ALI || ' nao permite reapresentar o cheque (sem fundos na 2a apresentacao, conta encerrada, pratica espuria, talao cancelado, roubo/furto).'); END IF;
            IF P_NOVA_PRE IS NULL THEN RAISE_APPLICATION_ERROR(-20100, 'Informe a nova Data Pre para reapresentar.'); END IF;
            IF TRUNC(P_NOVA_PRE) < W_DATA THEN RAISE_APPLICATION_ERROR(-20100, 'A nova Data Pre nao pode ser anterior a devolucao.'); END IF;
            IF NVL(CH.CHEQR_RE_SALDOPAG, 0) <= 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque ' || W_NUM || ' foi repassado a fornecedor: estorne o repasse pelo Mega antes de reapresentar.'); END IF;
        END IF;
        /* registro da devolucao */
        SELECT MEGA.CCS_SEQ_GFIN_CHQ_DEV.NEXTVAL INTO W_DEV FROM DUAL;
        INSERT INTO MEGA.CCS_TB_GFIN_CHQ_DEV (DEV_IN_CODIGO, CUS_IN_SEQUENCIA, DEV_DT_DATA, DEV_ST_ALINEA, DEV_IN_APRESENT, DEV_CH_ACAO, DEV_DT_NOVA_PRE, LOTE_IN_CODIGO, LOG_IN_CODIGO, DEV_ST_OBS, USU_IN_CODIGO, USU_ST_LOGIN, DEV_DT_INCLUSAO)
        VALUES (W_DEV, P_SEQ, W_DATA, W_ALI, W_APRES, W_ACAO, TRUNC(P_NOVA_PRE), W_LOTE, W_LOG, SUBSTR(P_OBS, 1, 400), P_USU, SUBSTR(P_LOGIN, 1, 60), SYSDATE);
        /* EXT: apresentacoes, estado da devolucao, sai do lote de deposito */
        MERGE INTO MEGA.CCS_TB_GFIN_CHQ_EXT E USING (SELECT P_SEQ S FROM DUAL) X ON (E.CUS_IN_SEQUENCIA = X.S)
        WHEN MATCHED THEN UPDATE SET E.CHQ_CH_DEVOL = CASE W_ACAO WHEN 'R' THEN 'R' WHEN 'A' THEN 'A' ELSE 'P' END,
                                     E.CHQ_IN_APRESENT = CASE WHEN W_ACAO = 'R' THEN NVL(E.CHQ_IN_APRESENT, 1) + 1 ELSE NVL(E.CHQ_IN_APRESENT, 1) END,
                                     E.LOTE_IN_CODIGO = NULL, E.CHQ_IN_USU_ALT = P_USU, E.CHQ_ST_USU_ALT = SUBSTR(P_LOGIN, 1, 60), E.CHQ_DT_ALT = SYSDATE
        WHEN NOT MATCHED THEN INSERT (CUS_IN_SEQUENCIA, CHQ_CH_DEVOL, CHQ_IN_APRESENT, CHQ_IN_USU_INC, CHQ_ST_USU_INC, CHQ_DT_INC)
                              VALUES (P_SEQ, CASE W_ACAO WHEN 'R' THEN 'R' WHEN 'A' THEN 'A' ELSE 'P' END, CASE WHEN W_ACAO = 'R' THEN 2 ELSE 1 END, P_USU, SUBSTR(P_LOGIN, 1, 60), SYSDATE);
        BEGIN
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('vUSU_IN_CODIGO', P_USU);
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('VUSU_IN_CODIGO', P_USU);
            MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('VCOMP_ST_NOME', 'GESTOR FINANCEIRO');
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
        /* Mega: status e texto da Ocorrencia */
        IF W_ACAO = 'R' THEN
            UPDATE MEGA.CUS_FIN_CHEQUESCRE
               SET CHEQR_CH_STATUS = 'B', CHEQR_DT_DATAPRE = TRUNC(P_NOVA_PRE), CUS_DT_CHEQR_CH_STATUS = SYSDATE,
                   CHEQR_ST_STATUS = SUBSTR('REAPRESENTADO (' || (W_APRES + 1) || 'A APRESENTACAO) GESTOR ' || TO_CHAR(SYSDATE, 'DD/MM/YY') || ' - MOTIVO ' || W_ALI || CASE WHEN TRIM(CHEQR_ST_STATUS) IS NOT NULL THEN ' | ' || TRIM(CHEQR_ST_STATUS) END, 1, 100),
                   CHEQR_IN_ALTERACAO = NVL(W_USU_MEGA, CHEQR_IN_ALTERACAO), CHEQR_DT_ALTERACAO = SYSDATE
             WHERE CUS_IN_SEQUENCIA = P_SEQ;
        ELSE
            UPDATE MEGA.CUS_FIN_CHEQUESCRE
               SET CHEQR_CH_STATUS = 'D', CUS_DT_CHEQR_CH_STATUS = SYSDATE,
                   CHEQR_ST_STATUS = SUBSTR('MOTIVO ' || W_ALI || ' - GESTOR ' || TO_CHAR(SYSDATE, 'DD/MM/YY') || CASE WHEN TRIM(CHEQR_ST_STATUS) IS NOT NULL THEN ' | ' || TRIM(CHEQR_ST_STATUS) END, 1, 100),
                   CHEQR_IN_ALTERACAO = NVL(W_USU_MEGA, CHEQR_IN_ALTERACAO), CHEQR_DT_ALTERACAO = SYSDATE
             WHERE CUS_IN_SEQUENCIA = P_SEQ;
        END IF;
        /* A: reabre as parcelas baixadas pelo cheque (bloco do motor de cheque devolvido, sql/44) */
        IF W_ACAO = 'A' THEN
            FIN_PCK_MOVIMENTO.COMP_ST_NOME := 'MEGA'; FIN_PCK_MOVIMENTO.USU_IN_CODIGO := P_USU;
            /* a trava de exclusao/estorno de baixa (CCS_T_LIBERA_EXC_ALT_REF, sql/14) so age com usuario no contexto; integracoes com
               usuario 0 passam - e assim que o motor de cheque devolvido do BXC roda. O usuario fica registrado no log do Gestor. */
            BEGIN
                MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('vUSU_IN_CODIGO', 0);
                MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('VUSU_IN_CODIGO', 0);
            EXCEPTION WHEN OTHERS THEN NULL;
            END;
            SELECT COUNT(*) INTO W_NPAG FROM MEGA.CUS_FIN_CHEQUESCRE_OCO X
             WHERE X.CUS_IN_SEQUENCIA = P_SEQ AND UPPER(X.CUSO_ST_TPCONTA) = 'PAGAR' AND X.CUSO_ST_OCORRENCIA LIKE 'BAIXA%' AND X.MOV_IN_NUMLANCTO_REF IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM MEGA.CUS_FIN_CHEQUESCRE_OCO E WHERE E.CUS_IN_SEQUENCIA = X.CUS_IN_SEQUENCIA AND E.CUSO_ST_OCORRENCIA LIKE 'ESTORNO%' AND E.MOV_IN_NUMLANCTO_REF = X.MOV_IN_NUMLANCTO_REF);
            FOR O IN (SELECT X.* FROM MEGA.CUS_FIN_CHEQUESCRE_OCO X
                       WHERE X.CUS_IN_SEQUENCIA = P_SEQ AND UPPER(X.CUSO_ST_TPCONTA) = 'RECEBER' AND X.CUSO_ST_OCORRENCIA LIKE 'BAIXA%' AND X.MOV_IN_NUMLANCTO_REF IS NOT NULL
                         AND NOT EXISTS (SELECT 1 FROM MEGA.CUS_FIN_CHEQUESCRE_OCO E WHERE E.CUS_IN_SEQUENCIA = X.CUS_IN_SEQUENCIA AND E.CUSO_ST_OCORRENCIA LIKE 'ESTORNO%' AND E.MOV_IN_NUMLANCTO_REF = X.MOV_IN_NUMLANCTO_REF)
                       ORDER BY X.CUSO_IN_CODIGO) LOOP
                DECLARE
                    BX MEGA.FIN_MOVIMENTO%ROWTYPE; TT MEGA.FIN_MOVIMENTO%ROWTYPE; W_LISTA_MOV VARCHAR2(400);
                    W_KN NUMBER := 0; W_KV NUMBER := 0; W_KTXT VARCHAR2(1500); W_KEST NUMBER;
                BEGIN
                    SAVEPOINT SP_GFIN_CHQ_PARC;
                    BEGIN
                        SELECT M.* INTO BX FROM MEGA.FIN_MOVIMENTO M
                         WHERE M.ORG_TAB_IN_CODIGO = C_ORG_TAB AND M.ORG_PAD_IN_CODIGO = C_ORG_PAD AND M.ORG_IN_CODIGO = O.ORG_IN_CODIGO AND M.ORG_TAU_ST_CODIGO = C_ORG_TAU
                           AND M.MOV_TAB_IN_CODIGO = C_MOV_TAB AND M.MOV_IN_NUMLANCTO = O.MOV_IN_NUMLANCTO_REF AND M.CONT_TAC_ST_CODIGO = 'MVCRE' AND M.TREF_ST_CODIGO = 'BXCRE'
                           AND M.MOV_ST_COMPLHIST LIKE '%NUMERO DO CHEQUE:%';
                    EXCEPTION WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Baixa ' || O.MOV_IN_NUMLANCTO_REF || ' do cheque nao encontrada no Mega: trate pelo Mega.');
                    END;
                    SELECT COUNT(*) INTO W_N FROM MEGA.CON_LANCAMENTO C WHERE C.ACAOM_ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND C.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA;
                    IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'A baixa do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') ja foi contabilizada: estorne pelo Mega.'); END IF;
                    SELECT COUNT(*) INTO W_N FROM MEGA.FIN_MOVIMENTO M WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA
                       AND NOT ((M.TPD_ST_CODIGO = 'DOCTEDP' AND M.TREF_ST_CODIGO IS NULL) OR (M.TPD_ST_CODIGO = 'CREDITO' AND M.TREF_ST_CODIGO = 'BXCRE'));
                    IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'A baixa do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') tem juros, desconto ou outro movimento: estorne pelo Mega.'); END IF;
                    SELECT COUNT(*), SUM(CASE WHEN M.MOV_CH_CONCILIADO = 'S' OR M.CON_IN_SEQUENCIAL IS NOT NULL THEN 1 ELSE 0 END) INTO W_N, W_SALDO FROM MEGA.FIN_MOVIMENTO M
                     WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA;
                    IF W_N <> 2 THEN RAISE_APPLICATION_ERROR(-20100, 'A baixa do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') tem ' || W_N || ' movimentos (esperado 2): estorne pelo Mega.'); END IF;
                    IF W_SALDO > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'A baixa do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') esta conciliada: desconcilie pelo Mega.'); END IF;
                    SELECT LISTAGG(M.MOV_IN_NUMLANCTO, ',') WITHIN GROUP (ORDER BY M.MOV_IN_NUMLANCTO) INTO W_LISTA_MOV FROM MEGA.FIN_MOVIMENTO M
                     WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA;
                    SELECT COUNT(*) INTO W_N FROM MEGA.FIN_REFERENCIAFIN R
                     WHERE R.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND R.MOV_TAB_IN_CODIGO = C_MOV_TAB AND INSTR(',' || W_LISTA_MOV || ',', ',' || R.MOV_IN_NUMLANCTO || ',') = 0
                       AND (INSTR(',' || W_LISTA_MOV || ',', ',' || R.REF_MOV_IN_NUMLANCTO || ',') > 0 OR INSTR(',' || W_LISTA_MOV || ',', ',' || R.ORI_MOV_IN_NUMLANCTO || ',') > 0);
                    IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Ha outros lancamentos ligados a baixa do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || '): estorne pelo Mega.'); END IF;
                    BEGIN
                        SELECT M.* INTO TT FROM MEGA.FIN_MOVIMENTO M
                         WHERE M.ORG_TAB_IN_CODIGO = C_ORG_TAB AND M.ORG_PAD_IN_CODIGO = C_ORG_PAD AND M.ORG_IN_CODIGO = O.ORG_IN_CODIGO AND M.ORG_TAU_ST_CODIGO = C_ORG_TAU
                           AND M.MOV_TAB_IN_CODIGO = C_MOV_TAB AND M.MOV_IN_NUMLANCTO = O.MOV_IN_NUMLANCTO
                           AND EXISTS (SELECT 1 FROM MEGA.FIN_REFERENCIAFIN R WHERE R.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND R.MOV_IN_NUMLANCTO = BX.MOV_IN_NUMLANCTO AND R.REF_ST_TIPO = 'BXCRE'
                                          AND R.REF_MOV_SEQ_IN_CODIGO = M.MOV_SEQ_IN_CODIGO AND R.REF_MOV_IN_NUMLANCTO = M.MOV_IN_NUMLANCTO)
                           FOR UPDATE NOWAIT;
                    EXCEPTION
                        WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Titulo ' || O.MOV_IN_NUMLANCTO || ' da baixa do cheque nao encontrado: trate pelo Mega.');
                        WHEN E_OCUPADO THEN RAISE_APPLICATION_ERROR(-20100, 'Titulo ' || O.MOV_IN_NUMLANCTO || ' em uso por outro usuario no Mega.');
                    END;
                    /* [2026-12-07 - RONALDO FAJAN] COMISSAO DO CHEQUE DEVOLVIDO. Comissao ja EFETIVADA/PAGA (status F) sobre esta baixa:
                       cancela pelo CUS_P_CANCELA_COMISSAO_EFET sem COMMIT (mesma transacao, a simulacao desfaz). Ele grava a auditoria
                       (CUS_TB_COMISSAO_CANCELAMENTO), lanca o NEGATIVO (TLC 20, tipo M, status L, data de hoje) com o cheque e a alinea
                       na observacao, passa o original para C e solta o vinculo MOV_, liberando o DELETE da baixa abaixo. Antes a
                       parcela era PULADA (o trigger CUS_T_ESTORNA_COMISSAO_MOV recusa apagar baixa com comissao F) e o titulo seguia
                       baixado. Comissao ainda nao paga (L/P) segue sendo apagada pelo proprio trigger no DELETE: nao gera negativo.
                       Data de hoje (nao a da devolucao) para o negativo cair no fechamento aberto do representante. */
                    FOR K IN (SELECT CC.ORG_IN_CODIGO ORG, CC.COM_IN_SEQUENCIA COM, CC.REP_IN_CODIGO REP, NVL(CC.COM_RE_VALORCOMISSAO, 0) VCOM
                                FROM MEGA.FIN_MOVIMENTO Z, MEGA.CUS_VEN_CCCOMISSAO X, MEGA.VEN_CCCOMISSAO CC
                               WHERE Z.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND Z.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA
                                 AND X.MOV_ORG_TAB_IN_CODIGO = Z.ORG_TAB_IN_CODIGO AND X.MOV_ORG_PAD_IN_CODIGO = Z.ORG_PAD_IN_CODIGO AND X.MOV_ORG_IN_CODIGO = Z.ORG_IN_CODIGO
                                 AND X.MOV_ORG_TAU_ST_CODIGO = Z.ORG_TAU_ST_CODIGO AND X.MOV_TAB_IN_CODIGO = Z.MOV_TAB_IN_CODIGO AND X.MOV_SEQ_IN_CODIGO = Z.MOV_SEQ_IN_CODIGO
                                 AND X.MOV_IN_NUMLANCTO = Z.MOV_IN_NUMLANCTO
                                 AND CC.ORG_TAB_IN_CODIGO = X.ORG_TAB_IN_CODIGO AND CC.ORG_PAD_IN_CODIGO = X.ORG_PAD_IN_CODIGO AND CC.ORG_IN_CODIGO = X.ORG_IN_CODIGO
                                 AND CC.ORG_TAU_ST_CODIGO = X.ORG_TAU_ST_CODIGO AND CC.COM_IN_SEQUENCIA = X.COM_IN_SEQUENCIA
                                 AND CC.COM_CH_STATUS = 'F'
                               ORDER BY CC.COM_IN_SEQUENCIA) LOOP
                        MEGA.CUS_P_CANCELA_COMISSAO_EFET(K.ORG, K.COM, TRUNC(SYSDATE),
                            SUBSTR('CHEQUE ' || W_NUM || ' DEVOLVIDO (ALINEA ' || W_ALI || ' EM ' || TO_CHAR(W_DATA, 'DD/MM/YYYY') || ') - TITULO '
                                   || TT.MOV_ST_DOCUMENTO || '-' || TT.MOV_ST_PARCELA || ' REABERTO - GESTOR DEV ' || W_DEV || ' ' || UPPER(P_LOGIN), 1, 4000),
                            P_USU, 'S', 'N');
                        SELECT MAX(A.CAN_IN_SEQ_ESTORNO) INTO W_KEST FROM MEGA.CUS_TB_COMISSAO_CANCELAMENTO A
                         WHERE A.ORG_TAB_IN_CODIGO = C_ORG_TAB AND A.ORG_PAD_IN_CODIGO = C_ORG_PAD AND A.ORG_IN_CODIGO = K.ORG AND A.ORG_TAU_ST_CODIGO = C_ORG_TAU
                           AND A.COM_IN_SEQUENCIA = K.COM;
                        W_KN := W_KN + 1; W_KV := W_KV + K.VCOM;
                        W_KTXT := SUBSTR(W_KTXT || CASE WHEN W_KTXT IS NOT NULL THEN ', ' END || 'comissao ' || K.COM || ' rep ' || K.REP || ' R$ ' || VAL(K.VCOM)
                                         || ' (negativo ' || NVL(TO_CHAR(W_KEST), '?') || ', ' || TT.MOV_ST_DOCUMENTO || '-' || TT.MOV_ST_PARCELA || ')', 1, 1500);
                    END LOOP;
                    FOR M IN (SELECT X.* FROM MEGA.FIN_MOVIMENTO X WHERE X.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND X.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA ORDER BY X.MOV_IN_NUMLANCTO DESC FOR UPDATE NOWAIT) LOOP
                        DESATUALIZA(M);
                    END LOOP;
                    FOR M IN (SELECT X.MOV_SEQ_IN_CODIGO S, X.MOV_IN_NUMLANCTO L FROM MEGA.FIN_MOVIMENTO X WHERE X.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND X.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA ORDER BY X.MOV_IN_NUMLANCTO DESC) LOOP
                        DELETE FROM MEGA.FIN_REFERENCIAFIN WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                        DELETE FROM MEGA.FIN_LANCPROJ WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                        DELETE FROM MEGA.FIN_LANCCCUSTO WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                        DELETE FROM MEGA.FIN_LANCCLASSE WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                        DELETE FROM MEGA.FIN_MOVFIN WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                        DELETE FROM MEGA.FIN_MOVIMENTO WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                        IF SQL%ROWCOUNT <> 1 THEN RAISE_APPLICATION_ERROR(-20100, 'Movimento ' || M.L || ' da baixa do cheque nao pode ser apagado.'); END IF;
                    END LOOP;
                    DELETE FROM MEGA.GLO_ACAOMOVIMENTO WHERE ORG_TAB_IN_CODIGO = C_ORG_TAB AND ORG_PAD_IN_CODIGO = C_ORG_PAD AND ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND ORG_TAU_ST_CODIGO = C_ORG_TAU AND ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA;
                    SELECT COUNT(*) INTO W_N FROM MEGA.CUS_FIN_CHEQUESCRE_OCO E WHERE E.MOV_IN_NUMLANCTO_REF = BX.MOV_IN_NUMLANCTO AND E.CUSO_ST_OCORRENCIA LIKE 'ESTORNO%' AND E.CUS_IN_SEQUENCIA <> P_SEQ AND E.CUSO_DT_DATA >= SYSDATE - 1/1440;
                    IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O estorno da baixa ' || BX.MOV_IN_NUMLANCTO || ' atingiria outro cheque (numero repetido entre organizacoes): trate pelo Mega.'); END IF;
                    SELECT COUNT(*) INTO W_N FROM MEGA.CUS_FIN_CHEQUESCRE_OCO E WHERE E.CUS_IN_SEQUENCIA = P_SEQ AND E.MOV_IN_NUMLANCTO_REF = BX.MOV_IN_NUMLANCTO AND E.CUSO_ST_OCORRENCIA LIKE 'ESTORNO%';
                    IF W_N = 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O trigger do cheque nao registrou o estorno da baixa ' || BX.MOV_IN_NUMLANCTO || ': trate pelo Mega.'); END IF;
                    W_SALDO := FIN_PCK_UTILIDADE.F_ATUALIZASALDODOCUMENTO(pOrg => TT.ORG_IN_CODIGO, pSeq => TT.MOV_SEQ_IN_CODIGO, pLancto => TT.MOV_IN_NUMLANCTO, pLanctoVinc => 0);
                    UPDATE MEGA.CUS_FIN_CHEQUESCRE_OCO SET CHEQ_ST_ESTORNO = 'S'
                     WHERE CUS_IN_SEQUENCIA = P_SEQ AND MOV_IN_NUMLANCTO_REF = BX.MOV_IN_NUMLANCTO AND CUSO_ST_OCORRENCIA LIKE 'ESTORNO%' AND NVL(CHEQ_ST_ESTORNO, 'N') = 'N';
                    /* observacao no titulo reaberto (plano F5) */
                    UPDATE MEGA.FIN_MOVIMENTO
                       SET MOV_ST_COMPLHIST = SUBSTR('CHEQUE ' || W_NUM || ' DEVOLVIDO ALINEA ' || W_ALI || ' (' || W_APRES || ' APRESENTACAO(OES)) - GESTOR ' || TO_CHAR(SYSDATE, 'DD/MM/YY') || CASE WHEN TRIM(MOV_ST_COMPLHIST) IS NOT NULL THEN ' | ' || TRIM(MOV_ST_COMPLHIST) END, 1, 500)
                     WHERE ORG_TAB_IN_CODIGO = C_ORG_TAB AND ORG_PAD_IN_CODIGO = C_ORG_PAD AND ORG_IN_CODIGO = TT.ORG_IN_CODIGO AND ORG_TAU_ST_CODIGO = C_ORG_TAU
                       AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = TT.MOV_SEQ_IN_CODIGO AND MOV_IN_NUMLANCTO = TT.MOV_IN_NUMLANCTO;
                    W_NREAB := W_NREAB + 1; W_VREAB := W_VREAB + BX.MOV_RE_VALOR;
                    W_TITS := SUBSTR(W_TITS || CASE WHEN W_TITS IS NOT NULL THEN ', ' END || 'CR ' || TT.MOV_ST_DOCUMENTO || '-' || TT.MOV_ST_PARCELA || ' fil ' || TT.FIL_IN_CODIGO || ' org ' || TT.ORG_IN_CODIGO
                              || ' lanc ' || TT.MOV_IN_NUMLANCTO || ' (R$ ' || VAL(BX.MOV_RE_VALOR) || ', saldo ' || VAL(W_SALDO) || ')', 1, 2000);   -- [07/12/2026 sql/66] filial e lancamento no log
                    W_ZCR := SUBSTR(W_ZCR || CASE WHEN W_ZCR IS NOT NULL THEN ', ' END || TT.MOV_ST_DOCUMENTO || '-' || TT.MOV_ST_PARCELA || ' fil ' || TT.FIL_IN_CODIGO || ' (R$ ' || VAL(BX.MOV_RE_VALOR) || ')', 1, 1500);
                    /* [2026-12-07] so soma a comissao estornada da parcela que de fato reabriu */
                    IF W_KN > 0 THEN
                        W_NCOM := W_NCOM + W_KN; W_VCOM := W_VCOM + W_KV;
                        W_COMS := SUBSTR(W_COMS || CASE WHEN W_COMS IS NOT NULL THEN ', ' END || W_KTXT, 1, 1500);
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    /* -20922: trigger da comissao (nao deve mais ocorrer, a F e cancelada acima); -20935: comissao com titulo a pagar
                       do representante (desfazer o financeiro no Gestor de Comissoes); -20936: TLC 20 sem cadastro na filial. A parcela
                       fica baixada e vai para PULADOS com o motivo. */
                    IF SQLCODE IN (-20922, -20935, -20936) THEN
                        W_MSG := CASE WHEN SQLCODE = -20922 THEN NVL(REGEXP_SUBSTR(SQLERRM, 'COMISSAO N\. [0-9]+ DO REPRESENTANTE [0-9]+'), 'comissao ja paga')
                                      ELSE SUBSTR(REGEXP_REPLACE(SQLERRM, '^ORA-[0-9]+: ', ''), 1, 200) END;
                        ROLLBACK TO SP_GFIN_CHQ_PARC;
                        W_PUL := SUBSTR(W_PUL || CASE WHEN W_PUL IS NOT NULL THEN ', ' END || NVL(TT.MOV_ST_DOCUMENTO || '-' || TT.MOV_ST_PARCELA, 'lanc ' || O.MOV_IN_NUMLANCTO)
                                 || ' org ' || O.ORG_IN_CODIGO || ' (' || W_MSG || ')', 1, 1000);
                        W_MSG := NULL;
                    ELSE RAISE; END IF;
                END;
            END LOOP;
            /* [03/12/2026 - Alexandre Carvalho] P_REABRE_PAG = 'S': estorna o REPASSE (baixa 705 do contas a pagar) e reabre a duplicata do fornecedor.
               Pedido da Quality: "a intencao e o proprio portal reabrir essa duplicata do fornecedor". Mesmas travas do contas a receber:
               a acao-mov da baixa tem que ter so 2 movimentos (MVFIN do cheque na conta 1100 + MVCPA/BXCPA no titulo), nao contabilizada,
               nao conciliada, sem referencia de fora. A ocorrencia PAGAR guarda em _REF o MVFIN e em _REF2 o BXCPA; o trigger
               CCS_T_MOV_CHQ registra o ESTORNO ao apagar o MVFIN (e devolve o saldo a pagar do cheque). Qualquer recusa desfaz tudo. */
            IF W_PAG = 'S' THEN
                FOR O IN (SELECT X.* FROM MEGA.CUS_FIN_CHEQUESCRE_OCO X
                           WHERE X.CUS_IN_SEQUENCIA = P_SEQ AND UPPER(X.CUSO_ST_TPCONTA) = 'PAGAR' AND X.CUSO_ST_OCORRENCIA LIKE 'BAIXA%' AND X.MOV_IN_NUMLANCTO_REF IS NOT NULL
                             AND NOT EXISTS (SELECT 1 FROM MEGA.CUS_FIN_CHEQUESCRE_OCO E WHERE E.CUS_IN_SEQUENCIA = X.CUS_IN_SEQUENCIA AND E.CUSO_ST_OCORRENCIA LIKE 'ESTORNO%' AND E.MOV_IN_NUMLANCTO_REF = X.MOV_IN_NUMLANCTO_REF)
                           ORDER BY X.CUSO_IN_CODIGO) LOOP
                    DECLARE
                        BX MEGA.FIN_MOVIMENTO%ROWTYPE; TT MEGA.FIN_MOVIMENTO%ROWTYPE; W_LISTA_MOV VARCHAR2(400); W_ACM NUMBER; W_AP NUMBER; W_ORGP NUMBER; W_NORG NUMBER;
                        W_TREF VARCHAR2(10); W_NESP NUMBER; W_ADL NUMBER;   -- [07/12/2026 sql/66] BXCPA (2 movimentos) | BAIXAADI (3: + MVFIN ADIANT)
                    BEGIN
                        /* [07/12/2026 - Alexandre Carvalho, sql/65] o REPASSE pode estar em OUTRA organizacao: a ocorrencia guarda a org do cheque
                           (ex.: cheque 8191 org 20, repasse 4844759 e duplicata 1398-002 na org 30 fil 570) e o numero do lancamento repete entre
                           orgs. Acha a org pelo MVFIN do cheque (complemento NUMERO DO CHEQUE): a da ocorrencia se existir; senao a UNICA outra.
                           Medido em 07/12: 647 repasses ativos (BXCPA) em outra org davam "Repasse ... nao encontrado no Mega". */
                        SELECT COUNT(DISTINCT F.ORG_IN_CODIGO), MAX(F.ORG_IN_CODIGO) KEEP (DENSE_RANK FIRST ORDER BY CASE WHEN F.ORG_IN_CODIGO = O.ORG_IN_CODIGO THEN 0 ELSE 1 END),
                               SUM(CASE WHEN F.ORG_IN_CODIGO = O.ORG_IN_CODIGO THEN 1 ELSE 0 END)
                          INTO W_NORG, W_ORGP, W_N
                          FROM MEGA.FIN_MOVIMENTO F
                         WHERE F.MOV_TAB_IN_CODIGO = C_MOV_TAB AND F.MOV_IN_NUMLANCTO = O.MOV_IN_NUMLANCTO_REF AND F.CONT_TAC_ST_CODIGO = 'MVFIN'
                           AND F.MOV_ST_COMPLHIST LIKE '%NUMERO DO CHEQUE:%' AND INSTR(F.MOV_ST_COMPLHIST, W_NUM) > 0;
                        IF NVL(W_N, 0) = 0 AND W_NORG > 1 THEN RAISE_APPLICATION_ERROR(-20100, 'Repasse ' || O.MOV_IN_NUMLANCTO_REF || ' do cheque aparece em ' || W_NORG || ' organizacoes: estorne pelo Mega.'); END IF;
                        W_ORGP := NVL(W_ORGP, O.ORG_IN_CODIGO);
                        /* [07/12/2026 sql/66] repasse que e BAIXA DE PROVISAO DE ADIANTAMENTO (MVCPA BAIXAADI + MVFIN ADIANT): W_TREF = BAIXAADI */
                        SELECT COUNT(*) INTO W_N FROM MEGA.FIN_MOVIMENTO F, MEGA.FIN_MOVIMENTO Z
                         WHERE F.ORG_IN_CODIGO = W_ORGP AND F.MOV_TAB_IN_CODIGO = C_MOV_TAB AND F.MOV_IN_NUMLANCTO = O.MOV_IN_NUMLANCTO_REF AND F.CONT_TAC_ST_CODIGO = 'MVFIN'
                           AND Z.ORG_IN_CODIGO = F.ORG_IN_CODIGO AND Z.ACAOM_IN_SEQUENCIA = F.ACAOM_IN_SEQUENCIA AND Z.TREF_ST_CODIGO = 'BAIXAADI';
                        W_TREF := CASE WHEN W_N > 0 THEN 'BAIXAADI' ELSE 'BXCPA' END;
                        BEGIN
                            SELECT F.ACAOM_IN_SEQUENCIA INTO W_ACM FROM MEGA.FIN_MOVIMENTO F
                             WHERE F.ORG_TAB_IN_CODIGO = C_ORG_TAB AND F.ORG_PAD_IN_CODIGO = C_ORG_PAD AND F.ORG_IN_CODIGO = W_ORGP AND F.ORG_TAU_ST_CODIGO = C_ORG_TAU
                               AND F.MOV_TAB_IN_CODIGO = C_MOV_TAB AND F.MOV_IN_NUMLANCTO = O.MOV_IN_NUMLANCTO_REF AND F.CONT_TAC_ST_CODIGO = 'MVFIN'
                               AND F.MOV_ST_COMPLHIST LIKE '%NUMERO DO CHEQUE:%';
                            SELECT M.* INTO BX FROM MEGA.FIN_MOVIMENTO M
                             WHERE M.ORG_TAB_IN_CODIGO = C_ORG_TAB AND M.ORG_PAD_IN_CODIGO = C_ORG_PAD AND M.ORG_IN_CODIGO = W_ORGP AND M.ORG_TAU_ST_CODIGO = C_ORG_TAU
                               AND M.MOV_TAB_IN_CODIGO = C_MOV_TAB AND M.ACAOM_IN_SEQUENCIA = W_ACM AND M.CONT_TAC_ST_CODIGO = 'MVCPA' AND M.TREF_ST_CODIGO = W_TREF
                               AND M.MOV_ST_COMPLHIST LIKE '%NUMERO DO CHEQUE:%';
                        EXCEPTION
                            WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Repasse ' || O.MOV_IN_NUMLANCTO_REF || ' do cheque nao encontrado no Mega: estorne pelo Mega.');
                            WHEN TOO_MANY_ROWS THEN RAISE_APPLICATION_ERROR(-20100, 'O repasse ' || O.MOV_IN_NUMLANCTO_REF || ' pagou mais de um titulo na mesma baixa: estorne pelo Mega.');
                        END;
                        SELECT COUNT(*) INTO W_N FROM MEGA.CON_LANCAMENTO C WHERE C.ACAOM_ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND C.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA;
                        IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O repasse do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') ja foi contabilizado: estorne pelo Mega.'); END IF;
                        SELECT COUNT(*) INTO W_N FROM MEGA.FIN_MOVIMENTO M WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA
                           AND NOT ((M.CONT_TAC_ST_CODIGO = 'MVFIN' AND M.TREF_ST_CODIGO IS NULL) OR (M.CONT_TAC_ST_CODIGO = 'MVCPA' AND M.TREF_ST_CODIGO = W_TREF)
                                    OR (W_TREF = 'BAIXAADI' AND M.CONT_TAC_ST_CODIGO = 'MVFIN' AND M.TREF_ST_CODIGO = 'ADIANT'));
                        IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O repasse do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') tem juros, desconto ou outro movimento: estorne pelo Mega.'); END IF;
                        SELECT COUNT(*), SUM(CASE WHEN M.MOV_CH_CONCILIADO = 'S' OR M.CON_IN_SEQUENCIAL IS NOT NULL THEN 1 ELSE 0 END) INTO W_N, W_SALDO FROM MEGA.FIN_MOVIMENTO M
                         WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA;
                        W_NESP := CASE W_TREF WHEN 'BAIXAADI' THEN 3 ELSE 2 END;
                        IF W_N <> W_NESP THEN RAISE_APPLICATION_ERROR(-20100, 'O repasse do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') tem ' || W_N || ' movimentos (esperado ' || W_NESP || '): estorne pelo Mega.'); END IF;
                        IF W_SALDO > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O repasse do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') esta conciliado: desconcilie pelo Mega.'); END IF;
                        /* [07/12/2026 sql/66] ADIANTAMENTO JA USADO: desfaz cada uso (acao-mov 511: MVCPA DESCADI na duplicata paga + MVCPA AMORTADI no
                           adiantamento) e reabre a duplicata paga com ele. So o par exato, nao contabilizado, nao conciliado, sem referencia de fora. */
                        IF W_TREF = 'BAIXAADI' THEN
                            SELECT MAX(M.MOV_IN_NUMLANCTO), COUNT(*) INTO W_ADL, W_N FROM MEGA.FIN_MOVIMENTO M
                             WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA AND M.CONT_TAC_ST_CODIGO = 'MVFIN' AND M.TREF_ST_CODIGO = 'ADIANT';
                            IF W_N <> 1 THEN RAISE_APPLICATION_ERROR(-20100, 'Adiantamento do repasse do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') nao encontrado: estorne pelo Mega.'); END IF;
                            FOR U IN (SELECT DISTINCT X.ACAOM_IN_SEQUENCIA ACM FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO X
                                       WHERE R.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND R.MOV_TAB_IN_CODIGO = C_MOV_TAB AND (R.REF_MOV_IN_NUMLANCTO = W_ADL OR R.ORI_MOV_IN_NUMLANCTO = W_ADL)
                                         AND X.ORG_IN_CODIGO = R.ORG_IN_CODIGO AND X.MOV_TAB_IN_CODIGO = R.MOV_TAB_IN_CODIGO AND X.MOV_SEQ_IN_CODIGO = R.MOV_SEQ_IN_CODIGO
                                         AND X.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND X.ACAOM_IN_SEQUENCIA <> BX.ACAOM_IN_SEQUENCIA) LOOP
                                DECLARE
                                    DS MEGA.FIN_MOVIMENTO%ROWTYPE; T2 MEGA.FIN_MOVIMENTO%ROWTYPE; W_L2 VARCHAR2(400); W_S2 NUMBER; W_ND NUMBER; W_NA NUMBER; W_NC NUMBER;
                                BEGIN
                                    SELECT COUNT(*) INTO W_N FROM MEGA.CON_LANCAMENTO C WHERE C.ACAOM_ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND C.ACAOM_IN_SEQUENCIA = U.ACM;
                                    IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O adiantamento do cheque foi usado numa baixa ja contabilizada (acao-mov ' || U.ACM || '): estorne pelo Mega.'); END IF;
                                    SELECT COUNT(*), SUM(CASE WHEN M.CONT_TAC_ST_CODIGO = 'MVCPA' AND M.TREF_ST_CODIGO = 'DESCADI' THEN 1 ELSE 0 END),
                                           SUM(CASE WHEN M.CONT_TAC_ST_CODIGO = 'MVCPA' AND M.TREF_ST_CODIGO = 'AMORTADI' THEN 1 ELSE 0 END),
                                           SUM(CASE WHEN M.MOV_CH_CONCILIADO = 'S' OR M.CON_IN_SEQUENCIAL IS NOT NULL THEN 1 ELSE 0 END)
                                      INTO W_N, W_ND, W_NA, W_NC FROM MEGA.FIN_MOVIMENTO M WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = U.ACM;
                                    IF W_N <> 2 OR W_ND <> 1 OR W_NA <> 1 THEN RAISE_APPLICATION_ERROR(-20100, 'O adiantamento do cheque foi usado junto com outros lancamentos (acao-mov ' || U.ACM || ', ' || W_N || ' movimentos): estorne pelo Mega.'); END IF;
                                    IF W_NC > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O uso do adiantamento do cheque (acao-mov ' || U.ACM || ') esta conciliado: desconcilie pelo Mega.'); END IF;
                                    SELECT COUNT(*) INTO W_N FROM MEGA.FIN_MOVIMENTO M, MEGA.FIN_REFERENCIAFIN R
                                     WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = U.ACM AND M.TREF_ST_CODIGO = 'AMORTADI'
                                       AND R.ORG_IN_CODIGO = M.ORG_IN_CODIGO AND R.MOV_TAB_IN_CODIGO = M.MOV_TAB_IN_CODIGO AND R.MOV_SEQ_IN_CODIGO = M.MOV_SEQ_IN_CODIGO AND R.MOV_IN_NUMLANCTO = M.MOV_IN_NUMLANCTO
                                       AND R.REF_ST_TIPO = 'AMORTADI' AND R.REF_MOV_IN_NUMLANCTO = W_ADL;
                                    IF W_N <> 1 THEN RAISE_APPLICATION_ERROR(-20100, 'O uso do adiantamento (acao-mov ' || U.ACM || ') nao amortiza este adiantamento: estorne pelo Mega.'); END IF;
                                    SELECT M.* INTO DS FROM MEGA.FIN_MOVIMENTO M WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = U.ACM AND M.TREF_ST_CODIGO = 'DESCADI';
                                    SELECT LISTAGG(M.MOV_IN_NUMLANCTO, ',') WITHIN GROUP (ORDER BY M.MOV_IN_NUMLANCTO) INTO W_L2 FROM MEGA.FIN_MOVIMENTO M
                                     WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = U.ACM;
                                    /* referencia de fora do par apontando para ele (fora o adiantamento e a duplicata paga, que sao as pontas do proprio uso) */
                                    SELECT COUNT(*) INTO W_N FROM MEGA.FIN_REFERENCIAFIN R
                                     WHERE R.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND R.MOV_TAB_IN_CODIGO = C_MOV_TAB AND INSTR(',' || W_L2 || ',', ',' || R.MOV_IN_NUMLANCTO || ',') = 0
                                       AND (INSTR(',' || W_L2 || ',', ',' || R.REF_MOV_IN_NUMLANCTO || ',') > 0 OR INSTR(',' || W_L2 || ',', ',' || R.ORI_MOV_IN_NUMLANCTO || ',') > 0);
                                    IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'Ha outros lancamentos ligados ao uso do adiantamento (acao-mov ' || U.ACM || '): estorne pelo Mega.'); END IF;
                                    SELECT COUNT(*) INTO W_N FROM MEGA.FIN_CHEQUES Q WHERE Q.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND Q.MOV_TAB_IN_CODIGO = C_MOV_TAB AND INSTR(',' || W_L2 || ',', ',' || Q.MOV_IN_NUMLANCTO || ',') > 0;
                                    IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O uso do adiantamento (acao-mov ' || U.ACM || ') tem cheque de pagamento ligado: estorne pelo Mega.'); END IF;
                                    BEGIN
                                        SELECT M.* INTO T2 FROM MEGA.FIN_MOVIMENTO M
                                         WHERE M.ORG_TAB_IN_CODIGO = C_ORG_TAB AND M.ORG_PAD_IN_CODIGO = C_ORG_PAD AND M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ORG_TAU_ST_CODIGO = C_ORG_TAU AND M.MOV_TAB_IN_CODIGO = C_MOV_TAB
                                           AND (M.MOV_SEQ_IN_CODIGO, M.MOV_IN_NUMLANCTO) IN (SELECT R.REF_MOV_SEQ_IN_CODIGO, R.REF_MOV_IN_NUMLANCTO FROM MEGA.FIN_REFERENCIAFIN R
                                                 WHERE R.ORG_IN_CODIGO = DS.ORG_IN_CODIGO AND R.MOV_TAB_IN_CODIGO = DS.MOV_TAB_IN_CODIGO AND R.MOV_SEQ_IN_CODIGO = DS.MOV_SEQ_IN_CODIGO
                                                   AND R.MOV_IN_NUMLANCTO = DS.MOV_IN_NUMLANCTO AND R.REF_ST_TIPO = 'DESCADI')
                                           FOR UPDATE NOWAIT;
                                    EXCEPTION
                                        WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Duplicata paga com o adiantamento (acao-mov ' || U.ACM || ') nao encontrada: estorne pelo Mega.');
                                        WHEN TOO_MANY_ROWS THEN RAISE_APPLICATION_ERROR(-20100, 'O uso do adiantamento (acao-mov ' || U.ACM || ') aponta para mais de uma duplicata: estorne pelo Mega.');
                                        WHEN E_OCUPADO THEN RAISE_APPLICATION_ERROR(-20100, 'Duplicata paga com o adiantamento em uso por outro usuario no Mega.');
                                    END;
                                    FOR M IN (SELECT X.* FROM MEGA.FIN_MOVIMENTO X WHERE X.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND X.ACAOM_IN_SEQUENCIA = U.ACM ORDER BY X.MOV_IN_NUMLANCTO DESC FOR UPDATE NOWAIT) LOOP
                                        DESATUALIZA(M);
                                    END LOOP;
                                    FOR M IN (SELECT X.MOV_SEQ_IN_CODIGO S, X.MOV_IN_NUMLANCTO L FROM MEGA.FIN_MOVIMENTO X WHERE X.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND X.ACAOM_IN_SEQUENCIA = U.ACM ORDER BY X.MOV_IN_NUMLANCTO DESC) LOOP
                                        DELETE FROM MEGA.FIN_REFERENCIAFIN WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                                        DELETE FROM MEGA.FIN_LANCPROJ WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                                        DELETE FROM MEGA.FIN_LANCCCUSTO WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                                        DELETE FROM MEGA.FIN_LANCCLASSE WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                                        DELETE FROM MEGA.FIN_MOVFIN WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                                        DELETE FROM MEGA.FIN_MOVIMENTO WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                                        IF SQL%ROWCOUNT <> 1 THEN RAISE_APPLICATION_ERROR(-20100, 'Movimento ' || M.L || ' do uso do adiantamento nao pode ser apagado.'); END IF;
                                    END LOOP;
                                    DELETE FROM MEGA.GLO_ACAOMOVIMENTO WHERE ORG_TAB_IN_CODIGO = C_ORG_TAB AND ORG_PAD_IN_CODIGO = C_ORG_PAD AND ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND ORG_TAU_ST_CODIGO = C_ORG_TAU AND ACAOM_IN_SEQUENCIA = U.ACM;
                                    W_S2 := FIN_PCK_UTILIDADE.F_ATUALIZASALDODOCUMENTO(pOrg => T2.ORG_IN_CODIGO, pSeq => T2.MOV_SEQ_IN_CODIGO, pLancto => T2.MOV_IN_NUMLANCTO, pLanctoVinc => 0);
                                    W_L2 := 'ADIANTAMENTO DO CHEQUE ' || W_NUM || ' (DEVOLVIDO ALINEA ' || W_ALI || ') DESFEITO NESTA DUPLICATA - R$ ' || VAL(DS.MOV_RE_VALOR) || ' REABERTO - GESTOR ' || TO_CHAR(SYSDATE, 'DD/MM/YY');   -- VAL nao entra em SQL
                                    UPDATE MEGA.FIN_MOVIMENTO
                                       SET MOV_ST_COMPLHIST = SUBSTR(W_L2 || CASE WHEN TRIM(MOV_ST_COMPLHIST) IS NOT NULL THEN ' | ' || TRIM(MOV_ST_COMPLHIST) END, 1, 500)
                                     WHERE ORG_TAB_IN_CODIGO = C_ORG_TAB AND ORG_PAD_IN_CODIGO = C_ORG_PAD AND ORG_IN_CODIGO = T2.ORG_IN_CODIGO AND ORG_TAU_ST_CODIGO = C_ORG_TAU
                                       AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = T2.MOV_SEQ_IN_CODIGO AND MOV_IN_NUMLANCTO = T2.MOV_IN_NUMLANCTO;
                                    W_NREABU := W_NREABU + 1; W_VREABU := W_VREABU + DS.MOV_RE_VALOR;
                                    W_TITSU := SUBSTR(W_TITSU || CASE WHEN W_TITSU IS NOT NULL THEN ', ' END || 'AP ' || AP_DE(T2.ORG_IN_CODIGO, T2.MOV_SEQ_IN_CODIGO, T2.MOV_IN_NUMLANCTO) || ' ' || T2.MOV_ST_DOCUMENTO || '-' || T2.MOV_ST_PARCELA
                                               || ' fil ' || T2.FIL_IN_CODIGO || ' org ' || T2.ORG_IN_CODIGO || ' agente ' || T2.AGN_IN_CODIGO || ' (adiantamento R$ ' || VAL(DS.MOV_RE_VALOR) || ' desfeito, saldo ' || VAL(W_S2) || ')', 1, 2000);
                                    W_ZCP := SUBSTR(W_ZCP || CASE WHEN W_ZCP IS NOT NULL THEN ', ' END || 'AP ' || AP_DE(T2.ORG_IN_CODIGO, T2.MOV_SEQ_IN_CODIGO, T2.MOV_IN_NUMLANCTO) || ' - ' || T2.MOV_ST_DOCUMENTO || '-' || T2.MOV_ST_PARCELA
                                               || ' fil ' || T2.FIL_IN_CODIGO || ' (paga com o adiantamento, R$ ' || VAL(DS.MOV_RE_VALOR) || ')', 1, 1500);
                                END;
                            END LOOP;
                        END IF;
                        SELECT LISTAGG(M.MOV_IN_NUMLANCTO, ',') WITHIN GROUP (ORDER BY M.MOV_IN_NUMLANCTO) INTO W_LISTA_MOV FROM MEGA.FIN_MOVIMENTO M
                         WHERE M.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND M.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA;
                        SELECT COUNT(*) INTO W_N FROM MEGA.FIN_REFERENCIAFIN R
                         WHERE R.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND R.MOV_TAB_IN_CODIGO = C_MOV_TAB AND INSTR(',' || W_LISTA_MOV || ',', ',' || R.MOV_IN_NUMLANCTO || ',') = 0
                           AND (INSTR(',' || W_LISTA_MOV || ',', ',' || R.REF_MOV_IN_NUMLANCTO || ',') > 0 OR INSTR(',' || W_LISTA_MOV || ',', ',' || R.ORI_MOV_IN_NUMLANCTO || ',') > 0);
                        IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, CASE WHEN W_TREF = 'BAIXAADI' THEN 'O adiantamento gerado pelo repasse do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') ja foi usado em outro lancamento: estorne pelo Mega.'
                            ELSE 'Ha outros lancamentos ligados ao repasse do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || '): estorne pelo Mega.' END); END IF;
                        BEGIN
                            SELECT M.* INTO TT FROM MEGA.FIN_MOVIMENTO M
                             WHERE M.ORG_TAB_IN_CODIGO = C_ORG_TAB AND M.ORG_PAD_IN_CODIGO = C_ORG_PAD AND M.ORG_IN_CODIGO = W_ORGP AND M.ORG_TAU_ST_CODIGO = C_ORG_TAU
                               AND M.MOV_TAB_IN_CODIGO = C_MOV_TAB AND M.MOV_IN_NUMLANCTO = O.MOV_IN_NUMLANCTO
                               AND EXISTS (SELECT 1 FROM MEGA.FIN_REFERENCIAFIN R WHERE R.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND R.MOV_IN_NUMLANCTO = BX.MOV_IN_NUMLANCTO AND R.REF_ST_TIPO = W_TREF
                                              AND R.REF_MOV_SEQ_IN_CODIGO = M.MOV_SEQ_IN_CODIGO AND R.REF_MOV_IN_NUMLANCTO = M.MOV_IN_NUMLANCTO)
                               FOR UPDATE NOWAIT;
                        EXCEPTION
                            WHEN NO_DATA_FOUND THEN RAISE_APPLICATION_ERROR(-20100, 'Duplicata ' || O.MOV_IN_NUMLANCTO || ' do repasse nao encontrada: estorne pelo Mega.');
                            WHEN E_OCUPADO THEN RAISE_APPLICATION_ERROR(-20100, 'Duplicata ' || O.MOV_IN_NUMLANCTO || ' em uso por outro usuario no Mega.');
                        END;
                        FOR M IN (SELECT X.* FROM MEGA.FIN_MOVIMENTO X WHERE X.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND X.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA ORDER BY X.MOV_IN_NUMLANCTO DESC FOR UPDATE NOWAIT) LOOP
                            DESATUALIZA(M);
                        END LOOP;
                        /* [03/12/2026] o repasse grava o cheque de PAGAMENTO do Mega (FIN_CHEQUES, CHP banco 999, ligado ao MVFIN da conta 1100) e a ligacao
                           dele com a duplicata (FIN_CHEQUESBAIXAS). A prova de 03/12 parou em ORA-02292 MOV_PERTENCE_CHEQ. So apaga se for exatamente isso:
                           qualquer outro FIN_CHEQUES nos movimentos da baixa, ou dependente (web, pagamento autorizado, cancelamento, cheque recebido
                           apontando para ele) ou ligacao com outra duplicata -> recusa e manda estornar pelo Mega. */
                        SELECT COUNT(*) INTO W_N FROM MEGA.FIN_CHEQUES Q
                         WHERE Q.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND Q.MOV_TAB_IN_CODIGO = C_MOV_TAB AND INSTR(',' || W_LISTA_MOV || ',', ',' || Q.MOV_IN_NUMLANCTO || ',') > 0
                           AND NOT (Q.TPD_ST_CODIGO = 'CHP' AND Q.MOV_IN_NUMLANCTO = O.MOV_IN_NUMLANCTO_REF);
                        IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O repasse do cheque (acao-mov ' || BX.ACAOM_IN_SEQUENCIA || ') tem outro cheque de pagamento ligado: estorne pelo Mega.'); END IF;
                        FOR Q IN (SELECT X.ORG_TAB_IN_CODIGO OT, X.ORG_PAD_IN_CODIGO OP, X.ORG_IN_CODIGO OI, X.ORG_TAU_ST_CODIGO OU, X.CHEQ_TAB_IN_CODIGO T, X.CHEQ_SEQ_IN_CODIGO S, X.CHEQ_IN_NUMLANCTO L
                                    FROM MEGA.FIN_CHEQUES X WHERE X.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND X.MOV_TAB_IN_CODIGO = C_MOV_TAB AND X.MOV_IN_NUMLANCTO = O.MOV_IN_NUMLANCTO_REF
                                     AND X.TPD_ST_CODIGO = 'CHP' FOR UPDATE NOWAIT) LOOP
                            SELECT (SELECT COUNT(*) FROM MEGA.WEB_FINCHEQUE W WHERE W.FCE_ORG_IN_CODIGO = Q.OI AND W.FCE_CHEQ_TAB_IN_CODIGO = Q.T AND W.FCE_CHEQ_SEQ_IN_CODIGO = Q.S AND W.FCE_CHEQ_IN_NUMLANCTO = Q.L)
                                 + (SELECT COUNT(*) FROM MEGA.FIN_PAGTOAUTORIZADO W WHERE W.ORG_IN_CODIGO = Q.OI AND W.CHEQ_TAB_IN_CODIGO = Q.T AND W.CHEQ_SEQ_IN_CODIGO = Q.S AND W.CHEQ_IN_NUMLANCTO = Q.L)
                                 + (SELECT COUNT(*) FROM MEGA.FIN_CHQCANCELADOCPA W WHERE W.ORG_IN_CODIGO = Q.OI AND W.CHEQ_TAB_IN_CODIGO = Q.T AND W.CHEQ_SEQ_IN_CODIGO = Q.S AND W.CHEQ_IN_NUMLANCTO = Q.L)
                                 + (SELECT COUNT(*) FROM MEGA.CUS_FIN_CHEQUESCRE W WHERE W.CPA_ORG_IN_CODIGO = Q.OI AND W.CPA_CHEQ_TAB_IN_CODIGO = Q.T AND W.CPA_CHEQ_SEQ_IN_CODIGO = Q.S AND W.CPA_CHEQ_IN_NUMLANCTO = Q.L)
                                 + (SELECT COUNT(*) FROM MEGA.FIN_CHEQUESBAIXAS W WHERE W.ORG_IN_CODIGO = Q.OI AND W.CHEQ_TAB_IN_CODIGO = Q.T AND W.CHEQ_SEQ_IN_CODIGO = Q.S AND W.CHEQ_IN_NUMLANCTO = Q.L
                                                  AND NOT (W.MOV_TAB_IN_CODIGO = C_MOV_TAB AND W.MOV_SEQ_IN_CODIGO = TT.MOV_SEQ_IN_CODIGO AND W.MOV_IN_NUMLANCTO = TT.MOV_IN_NUMLANCTO))
                              INTO W_N FROM DUAL;
                            IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O cheque de pagamento ' || Q.L || ' do repasse tem outros vinculos no Mega (autorizacao, cancelamento ou outra duplicata): estorne pelo Mega.'); END IF;
                            DELETE FROM MEGA.FIN_CHEQUESBAIXAS WHERE ORG_TAB_IN_CODIGO = Q.OT AND ORG_PAD_IN_CODIGO = Q.OP AND ORG_IN_CODIGO = Q.OI AND ORG_TAU_ST_CODIGO = Q.OU
                               AND CHEQ_TAB_IN_CODIGO = Q.T AND CHEQ_SEQ_IN_CODIGO = Q.S AND CHEQ_IN_NUMLANCTO = Q.L;
                            DELETE FROM MEGA.FIN_CHEQUES WHERE ORG_TAB_IN_CODIGO = Q.OT AND ORG_PAD_IN_CODIGO = Q.OP AND ORG_IN_CODIGO = Q.OI AND ORG_TAU_ST_CODIGO = Q.OU
                               AND CHEQ_TAB_IN_CODIGO = Q.T AND CHEQ_SEQ_IN_CODIGO = Q.S AND CHEQ_IN_NUMLANCTO = Q.L;
                            IF SQL%ROWCOUNT <> 1 THEN RAISE_APPLICATION_ERROR(-20100, 'Cheque de pagamento ' || Q.L || ' do repasse nao pode ser apagado.'); END IF;
                        END LOOP;
                        FOR M IN (SELECT X.MOV_SEQ_IN_CODIGO S, X.MOV_IN_NUMLANCTO L FROM MEGA.FIN_MOVIMENTO X WHERE X.ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND X.ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA ORDER BY X.MOV_IN_NUMLANCTO DESC) LOOP
                            DELETE FROM MEGA.FIN_REFERENCIAFIN WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                            DELETE FROM MEGA.FIN_LANCPROJ WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                            DELETE FROM MEGA.FIN_LANCCCUSTO WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                            DELETE FROM MEGA.FIN_LANCCLASSE WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                            DELETE FROM MEGA.FIN_MOVFIN WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                            DELETE FROM MEGA.FIN_MOVIMENTO WHERE ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = M.S AND MOV_IN_NUMLANCTO = M.L;
                            IF SQL%ROWCOUNT <> 1 THEN RAISE_APPLICATION_ERROR(-20100, 'Movimento ' || M.L || ' do repasse do cheque nao pode ser apagado.'); END IF;
                        END LOOP;
                        DELETE FROM MEGA.GLO_ACAOMOVIMENTO WHERE ORG_TAB_IN_CODIGO = C_ORG_TAB AND ORG_PAD_IN_CODIGO = C_ORG_PAD AND ORG_IN_CODIGO = BX.ORG_IN_CODIGO AND ORG_TAU_ST_CODIGO = C_ORG_TAU AND ACAOM_IN_SEQUENCIA = BX.ACAOM_IN_SEQUENCIA;
                        SELECT COUNT(*) INTO W_N FROM MEGA.CUS_FIN_CHEQUESCRE_OCO E WHERE E.MOV_IN_NUMLANCTO_REF = O.MOV_IN_NUMLANCTO_REF AND E.CUSO_ST_OCORRENCIA LIKE 'ESTORNO%' AND E.CUS_IN_SEQUENCIA <> P_SEQ AND E.CUSO_DT_DATA >= SYSDATE - 1/1440;
                        IF W_N > 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O estorno do repasse ' || O.MOV_IN_NUMLANCTO_REF || ' atingiria outro cheque (numero repetido entre organizacoes): trate pelo Mega.'); END IF;
                        SELECT COUNT(*) INTO W_N FROM MEGA.CUS_FIN_CHEQUESCRE_OCO E WHERE E.CUS_IN_SEQUENCIA = P_SEQ AND E.MOV_IN_NUMLANCTO_REF = O.MOV_IN_NUMLANCTO_REF AND E.CUSO_ST_OCORRENCIA LIKE 'ESTORNO%';
                        IF W_N = 0 THEN RAISE_APPLICATION_ERROR(-20100, 'O trigger do cheque nao registrou o estorno do repasse ' || O.MOV_IN_NUMLANCTO_REF || ': trate pelo Mega.'); END IF;
                        W_SALDO := FIN_PCK_UTILIDADE.F_ATUALIZASALDODOCUMENTO(pOrg => TT.ORG_IN_CODIGO, pSeq => TT.MOV_SEQ_IN_CODIGO, pLancto => TT.MOV_IN_NUMLANCTO, pLanctoVinc => 0);
                        UPDATE MEGA.CUS_FIN_CHEQUESCRE_OCO SET CHEQ_ST_ESTORNO = 'S'
                         WHERE CUS_IN_SEQUENCIA = P_SEQ AND MOV_IN_NUMLANCTO_REF = O.MOV_IN_NUMLANCTO_REF AND CUSO_ST_OCORRENCIA LIKE 'ESTORNO%' AND NVL(CHEQ_ST_ESTORNO, 'N') = 'N';
                        UPDATE MEGA.FIN_MOVIMENTO
                           SET MOV_ST_COMPLHIST = SUBSTR('CHEQUE ' || W_NUM || ' REPASSADO E DEVOLVIDO ALINEA ' || W_ALI || CASE WHEN W_TREF = 'BAIXAADI' THEN ' - ADIANTAMENTO ESTORNADO E PROVISAO REABERTA' ELSE ' - DUPLICATA REABERTA' END || ' - GESTOR ' || TO_CHAR(SYSDATE, 'DD/MM/YY') || CASE WHEN TRIM(MOV_ST_COMPLHIST) IS NOT NULL THEN ' | ' || TRIM(MOV_ST_COMPLHIST) END, 1, 500)
                         WHERE ORG_TAB_IN_CODIGO = C_ORG_TAB AND ORG_PAD_IN_CODIGO = C_ORG_PAD AND ORG_IN_CODIGO = TT.ORG_IN_CODIGO AND ORG_TAU_ST_CODIGO = C_ORG_TAU
                           AND MOV_TAB_IN_CODIGO = C_MOV_TAB AND MOV_SEQ_IN_CODIGO = TT.MOV_SEQ_IN_CODIGO AND MOV_IN_NUMLANCTO = TT.MOV_IN_NUMLANCTO;
                        W_NREABP := W_NREABP + 1; W_VREABP := W_VREABP + BX.MOV_RE_VALOR;
                        W_TITSP := SUBSTR(W_TITSP || CASE WHEN W_TITSP IS NOT NULL THEN ', ' END || 'AP ' || AP_DE(TT.ORG_IN_CODIGO, TT.MOV_SEQ_IN_CODIGO, TT.MOV_IN_NUMLANCTO) || ' ' || TT.MOV_ST_DOCUMENTO || '-' || TT.MOV_ST_PARCELA
                                   || ' fil ' || TT.FIL_IN_CODIGO || ' org ' || TT.ORG_IN_CODIGO || ' (R$ ' || VAL(BX.MOV_RE_VALOR) || ', saldo ' || VAL(W_SALDO) || CASE WHEN W_TREF = 'BAIXAADI' THEN ', provisao de adiantamento: adiantamento estornado' END || ')', 1, 2000);
                        /* [03/12/2026] numero da AP como a tela do Mega mostra (FIN_CONTASPAGAR.CPA_IN_AP; ex.: 1906240554), nao o lancamento interno */
                        SELECT MAX(P.CPA_IN_AP) INTO W_AP FROM MEGA.FIN_CONTASPAGAR P WHERE P.ORG_IN_CODIGO = TT.ORG_IN_CODIGO AND P.MOV_TAB_IN_CODIGO = C_MOV_TAB
                           AND P.MOV_SEQ_IN_CODIGO = TT.MOV_SEQ_IN_CODIGO AND P.MOV_IN_NUMLANCTO = TT.MOV_IN_NUMLANCTO;
                        W_ZCP := SUBSTR(W_ZCP || CASE WHEN W_ZCP IS NOT NULL THEN ', ' END || 'AP ' || NVL(TO_CHAR(W_AP), '?') || ' - ' || TT.MOV_ST_DOCUMENTO || '-' || TT.MOV_ST_PARCELA || ' fil ' || TT.FIL_IN_CODIGO || ' (R$ ' || VAL(BX.MOV_RE_VALOR) || CASE WHEN W_TREF = 'BAIXAADI' THEN ', adiantamento estornado' END || ')', 1, 1500);
                    END;
                END LOOP;
                W_NPAG := 0;
            END IF;
            /* funcao local (VAL) nao entra em SQL: monta o texto em PL/SQL */
            W_DET := SUBSTR(W_TITS || CASE WHEN W_TITSP IS NOT NULL THEN ' | CP: ' || W_TITSP END || CASE WHEN W_TITSU IS NOT NULL THEN ' | PAGAS COM O ADIANTAMENTO E REABERTAS: ' || W_TITSU END
                     || CASE WHEN W_NCOM > 0 THEN ' | COMISSAO ESTORNADA (' || W_NCOM || ') R$ ' || VAL(W_VCOM) || ': ' || W_COMS END, 1, 2000);
            UPDATE MEGA.CCS_TB_GFIN_CHQ_DEV SET DEV_IN_REABERTOS = W_NREAB, DEV_RE_REABERTO = W_VREAB,
                   DEV_ST_TITULOS = W_DET, DEV_ST_PULADAS = W_PUL WHERE DEV_IN_CODIGO = W_DEV;
            W_DET := NULL;
            BEGIN
                MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('vUSU_IN_CODIGO', P_USU);
                MEGA.GLO_PCK_CONTEXTO.P_SETAVARIAVEL('VUSU_IN_CODIGO', P_USU);
            EXCEPTION WHEN OTHERS THEN NULL;
            END;
        END IF;
        /* funcao local (VAL) nao pode entrar em SQL: monta o detalhe em PL/SQL antes */
        W_DET := ' | cheque ' || W_NUM || ' apresentacao ' || W_APRES || CASE WHEN W_LOTE IS NOT NULL THEN ' (saiu do lote ' || W_LOTE || ')' END
              || CASE WHEN W_ACAO = 'A' THEN ' | reabertos ' || W_NREAB || ' R$ ' || VAL(W_VREAB) || ': ' || W_TITS
                                             || CASE WHEN W_NCOM > 0 THEN ' | comissao estornada (' || W_NCOM || ') R$ ' || VAL(W_VCOM) || ': ' || W_COMS END
                                             || CASE WHEN W_PUL IS NOT NULL THEN ' | PULADOS (comissao): ' || W_PUL END || CASE WHEN W_NREABP > 0 THEN ' | CP reabertos ' || W_NREABP || ' R$ ' || VAL(W_VREABP) || ': ' || W_TITSP END
                                             || CASE WHEN W_NREABU > 0 THEN ' | pagas com o adiantamento e reabertas ' || W_NREABU || ' R$ ' || VAL(W_VREABU) || ': ' || W_TITSU END
                                             || CASE WHEN W_NPAG > 0 THEN ' | repasse (' || W_NPAG || ') NAO estornado: pelo Mega' END END;
        UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_RE_VALOR = CH.CHEQR_RE_VALOR, ORG_IN_CODIGO = CH.ORG_IN_CODIGO, FIL_IN_CODIGO = CH.FIL_IN_CODIGO, LOTE_IN_CODIGO = W_LOTE,
               LOG_ST_DETALHE = SUBSTR(LOG_ST_DETALHE || W_DET, 1, 2000)
         WHERE LOG_IN_CODIGO = W_LOG;
        W_MSG := CASE W_ACAO
                   WHEN 'R' THEN 'Cheque ' || W_NUM || ' reapresentado (' || (W_APRES + 1) || 'a apresentacao), nova Data Pre ' || TO_CHAR(P_NOVA_PRE, 'DD/MM/YYYY') || '.'
                   WHEN 'A' THEN 'Cheque ' || W_NUM || ' devolvido (alinea ' || W_ALI || '): ' || W_NREAB || ' titulo(s) reaberto(s), R$ ' || VAL(W_VREAB) || CASE WHEN W_TITS IS NOT NULL THEN ' (' || W_TITS || ')' END
                                 || CASE WHEN W_NCOM > 0 THEN '. Comissao ja paga estornada com lancamento negativo (' || W_NCOM || ', R$ ' || VAL(W_VCOM) || '): ' || W_COMS END
                                 || CASE WHEN W_PUL IS NOT NULL THEN '. PULADOS (comissao, tratar no Gestor de Comissoes): ' || W_PUL END || CASE WHEN W_NREABP > 0 THEN '. Contas a pagar: ' || W_NREABP || ' duplicata(s) do fornecedor reaberta(s), R$ ' || VAL(W_VREABP) || ' (' || W_TITSP || ')' END
                                 || CASE WHEN W_NREABU > 0 THEN '. Pagas com o adiantamento do cheque e reabertas: ' || W_NREABU || ', R$ ' || VAL(W_VREABU) || ' (' || W_TITSU || ')' END
                                 || CASE WHEN W_NPAG > 0 THEN '. Repasse a fornecedor nao estornado: marque a opcao reabrir tambem o contas a pagar ou faca pelo Mega' END || '.'
                   ELSE 'Devolucao do cheque ' || W_NUM || ' registrada (alinea ' || W_ALI || ', ' || W_APRES || 'a apresentacao). Aguarda decisao: reapresentar ou reabrir.' END;
        /* [03/12/2026] aviso no WhatsApp (fila CCS_TB_ZAP_MSG_ATIVO, linha 1, lista CHQ_DEV_ZAP_LISTA) quando reabre titulos; na simulacao o
           ROLLBACK abaixo desfaz a mensagem junto com o resto. Pedido: "Cheque n xxx Agente xxx devolvido e reaberto os titulos xxx do Contas a
           Receber e xxx do Contas a Pagar". Desliga com CHQ_DEV_WHATS = 0. */
        IF W_ACAO = 'A' AND (W_NREAB + W_NREABP) > 0 THEN
            SELECT NVL(MAX(CASE WHEN PARAM_ST_CHAVE = 'CHQ_DEV_WHATS' THEN PARAM_RE_VALOR END), 0), NVL(MAX(CASE WHEN PARAM_ST_CHAVE = 'CHQ_DEV_ZAP_LISTA' THEN PARAM_RE_VALOR END), 0)
              INTO W_ZLIGA, W_ZLISTA FROM MEGA.CCS_TB_GFIN_PARAM WHERE PARAM_ST_CHAVE IN ('CHQ_DEV_WHATS', 'CHQ_DEV_ZAP_LISTA');
            IF W_ZLIGA = 1 AND W_ZLISTA > 0 THEN
                BEGIN
                    SELECT A.AGN_ST_NOME INTO W_AGN_NOME FROM MEGA.GLO_AGENTES A
                     WHERE A.AGN_TAB_IN_CODIGO = CH.AGN_TAB_IN_CODIGO AND A.AGN_PAD_IN_CODIGO = CH.AGN_PAD_IN_CODIGO AND A.AGN_IN_CODIGO = CH.AGN_IN_CODIGO AND ROWNUM = 1;
                EXCEPTION WHEN OTHERS THEN W_AGN_NOME := NULL;
                END;
                W_ZMSG := '*CHEQUE DEVOLVIDO*' || CHR(10)
                       || 'Cheque n. ' || W_NUM || ' - banco ' || LPAD(CH.BAN_IN_NUMERO, 3, '0') || ' - R$ ' || VAL(CH.CHEQR_RE_VALOR) || CHR(10)
                       || 'Agente: ' || CH.AGN_IN_CODIGO || ' - ' || W_AGN_NOME || CHR(10)
                       || 'Emitente: ' || TRIM(CH.CHEQR_ST_EMITENTE) || CHR(10)
                       || 'Alinea ' || W_ALI || ' - devolvido em ' || TO_CHAR(W_DATA, 'DD/MM/YYYY') || CHR(10)
                       || 'Reabertos no Contas a Receber: ' || NVL(W_ZCR, 'nenhum') || CHR(10)
                       || 'Reabertos no Contas a Pagar: ' || NVL(W_ZCP, CASE WHEN W_NPAG > 0 THEN 'nenhum (repasse NAO estornado)' ELSE 'nenhum' END) || CHR(10)
                       || CASE WHEN W_NCOM > 0 THEN 'Comissao estornada (lancamento negativo): ' || W_COMS || CHR(10) END
                       || CASE WHEN W_PUL IS NOT NULL THEN 'NAO reabertos (comissao, tratar no Gestor de Comissoes): ' || W_PUL || CHR(10) END
                       || '(Gestor Financeiro - Cheques, ' || P_LOGIN || ')';
                INSERT INTO MEGA.CCS_TB_ZAP_MSG_ATIVO (ZMSG_IN_CODIGO, ZLINHA_IN_CODIGO, ZMSG_IN_TAREFA, ZLISTA_IN_CODIGO, ZMSG_ST_MENSAGEM, ZMSG_BO_ENVIADO, ZMSG_DT_MENSAGEM)
                VALUES (0, 1, 9996, W_ZLISTA, SUBSTR(W_ZMSG, 1, 4000), 'N', SYSDATE)
                RETURNING ZMSG_IN_CODIGO INTO W_ZAP;
                W_MSG := SUBSTR(W_MSG || ' Aviso no WhatsApp enfileirado.', 1, 1500);
            END IF;
        END IF;
        IF NVL(P_SIMULAR, 'N') = 'S' THEN
            W_MSG := 'Simulacao sem erro: ' || W_MSG || ' Nada foi gravado.';
            ROLLBACK TO SP_GFIN_CHQ_DEV;
            W_ST := 'S';
        ELSE
            W_ST := 'B';
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            W_MSG := SUBSTR(REGEXP_REPLACE(SQLERRM, '^ORA-2010[0-9]: ', ''), 1, 1500);
            BEGIN ROLLBACK TO SP_GFIN_CHQ_DEV; EXCEPTION WHEN OTHERS THEN ROLLBACK;
                MEGA.CCS_P_GFIN_CHQ_LOGA(P_TOKEN, CASE W_ACAO WHEN 'R' THEN 'REAPRESENTA' WHEN 'A' THEN 'REABRE_CR' ELSE 'DEVOLUCAO' END, P_SEQ, NULL, NULL, NULL, 'erro', P_USU, P_LOGIN, W_LOG); END;
            W_ST := 'X';
    END;
    UPDATE MEGA.CCS_TB_GFIN_CHQ_LOG SET LOG_CH_STATUS = W_ST, LOG_ST_MENSAGEM = SUBSTR(W_MSG, 1, 1500) WHERE LOG_IN_CODIGO = W_LOG;
    COMMIT;
END CCS_P_GFIN_CHQ_DEVOLUCAO;
/
