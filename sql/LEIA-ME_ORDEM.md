# Ordem de aplicação dos scripts `sql/`

> Escrito em 07/12/2026, na unificação das 5 branches do Gestor (macbook, semana W50).

Os números **56, 57 e 58 estão duplicados**: duas frentes diferentes foram desenvolvidas em
paralelo, em branches separadas, e cada uma pegou o próximo número livre que via na sua branch.
Os arquivos têm nomes distintos, então o git não acusou conflito no merge — mas a numeração
deixou de ser uma ordem única.

| Nº | Cheques (branch `fix/cheques-foco`) | Outra frente |
|---|---|---|
| 56 | `56_cheques_f5_reabre_cp.sql` | `56_fin_analitico_modulo.sql` (Financeiro Analítico) |
| 57 | `57_cheques_f4_conta_livre.sql` | `57_pagamentos_fase1.sql` (Inteligência de Pagamentos) |
| 58 | `58_cheques_pagar_data_pre.sql` | `58_pagamentos_fase2.sql` (Inteligência de Pagamentos) |

**Os arquivos não foram renumerados de propósito**: os três pares já estão aplicados no
OCPDB493 e os números aparecem como estão nas entradas do diário de bordo e na documentação
temática (`Gestor_Financeiro_Cheques.md`, `Gestor_Financeiro_Pagamentos_Inteligencia.md`,
`Gestor_Financeiro_Analitico.md`). Renumerar quebraria essa correspondência.

## Ordem correta, se for preciso reaplicar do zero

Dentro de cada frente a ordem é a do número; entre frentes elas são independentes
(mexem em objetos e módulos diferentes). Sequência segura:

1. `50_pix_conciliacao.sql`, `51_bxc_retencao_pcc.sql`
2. Cheques: `52` → `53` → `54` → `55` → `56_cheques_f5_reabre_cp` → `57_cheques_f4_conta_livre` → `58_cheques_pagar_data_pre`
3. Financeiro Analítico: `56_fin_analitico_modulo`
4. Pagamentos: `57_pagamentos_fase1` → `58_pagamentos_fase2` → `57b_patch_pagamentos_arquivos_compartilhados.py`
5. BXC conta de loja: `60_bxc_dif_adto` → `61_bxc_dif_desconto` → `62_bxc_desc_resto_loja`
6. Cheques, depois do item 2: `64_cheques_dev_estorna_comissao` (07/12/2026, Ronaldo). Recria a
   `CCS_P_GFIN_CHQ_DEVOLUCAO` por cima da versão dos scripts 55/56: reaplicar 55 ou 56 depois dele apaga o
   estorno de comissão na devolução de cheque.
7. Cheques, depois do 64: `65_cheques_dev_repasse_outra_org` (07/12/2026, Alexandre/macmini). Recria a mesma procedure
   (cópia do 64) com o repasse procurado na org do MVFIN do cheque. Reaplicar 55, 56 ou 64 depois dele apaga a correção.
8. Cheques, depois do 65: `66_cheques_dev_estorna_adiantamento` (07/12/2026, Alexandre/macmini). Contém o 65 e passa a
   estornar o repasse que é baixa de provisão de adiantamento (MVFIN CHP + MVCPA BAIXAADI + MVFIN ADIANT), se não estiver
   contabilizado nem conciliado e se o adiantamento não tiver sido usado. Aplicar o 66 dispensa o 65. Reaplicar 55, 56, 64 ou 65 depois dele apaga a correção.

Não existe `sql/59`.

**Para o próximo script, use `67`** — não reaproveite 56, 57, 58 nem 59. (`63_cbc_dif_centavos.sql` aplicado em 07/12/2026: depois do 49, substitui as duas procedures dele. `64_cheques_dev_estorna_comissao.sql` aplicado em 07/12/2026. `65` = repasse em outra org. `66` = 65 + estorno do repasse de adiantamento.)
