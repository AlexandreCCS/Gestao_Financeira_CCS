-- ============================================================================
-- [04/12/2026 - Alexandre Carvalho] GESTOR FINANCEIRO: modulo FIN_ANALITICO = permissao PROPRIA do
-- relatorio "Financeiro Analitico" (menu Relatorios, rota /relatorios/financeiro-analitico,
-- API GET /financeiro-analitico*). E o relatorio do Mega trazido para o Gestor, com os mesmos
-- filtros que o Mega grava em MEGA.FIN_FINANCANALITICOPARAM.
-- Pedido do Alexandre (04/12): "faca uma tela no gestor financeiro, que traga de forma profissional
-- um relatorio com todos os filtros que tem no print".
-- Nome em ASCII puro (o deploy por SOAP corrompe acento); o rotulo bonito fica no web/src/modulos.js.
-- Ninguem recebe o modulo automaticamente: liberar em Administracao de Usuarios (admin 'A' ve tudo).
-- SOMENTE LEITURA: a tela nao grava nada no Mega.
-- ROLLBACK: DELETE FROM MEGA.CCS_TB_GFIN_USUARIO_MODULO WHERE MOD_ST_CODIGO='FIN_ANALITICO';
--           DELETE FROM MEGA.CCS_TB_GFIN_MODULO WHERE MOD_ST_CODIGO='FIN_ANALITICO';
-- ============================================================================
MERGE INTO MEGA.CCS_TB_GFIN_MODULO M
USING (SELECT 'FIN_ANALITICO' COD FROM DUAL) X
   ON (M.MOD_ST_CODIGO = X.COD)
 WHEN NOT MATCHED THEN
      INSERT (MOD_ST_CODIGO, MOD_ST_NOME, MOD_IN_ORDEM, MOD_CH_ATIVO)
      VALUES ('FIN_ANALITICO', 'Financeiro Analitico', 15, 'S')
/
