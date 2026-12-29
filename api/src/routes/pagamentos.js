// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Rotas do modulo Inteligencia de
// Pagamentos do Gestor Financeiro CCS - Fase 1 (espelho do modulo de credito,
// aplicado ao CONTAS A PAGAR). So leitura no Mega; tabelas proprias:
// CCS_TB_GFIN_FORN_SNAP (fotografia diaria), CCS_TB_GFIN_FORN_SCORE, CCS_TB_GFIN_FORN_PARAM (sql/57).
//   GET /pagamentos/painel           - KPIs, aging, classes, evolucao, forecast de desembolso,
//                                      gap de caixa, analise por filial, top credores, pagamentos por mes
//   GET /pagamentos/carteira         - todos os fornecedores pontuados
//   GET /pagamentos/fornecedor/:agn  - ficha do fornecedor (score, carteira ao vivo, serie, titulos, pagamentos)
//   GET /pagamentos/parametros (admin) / PUT - pesos e faixas
// [11/12/2026 macmini] PREVPDC (previsao de pedido de compra) fora de tudo e vencimento pelo proximo dia util
// (MEGA.CCS_F_GFIN_DIA_UTIL, sql/68) - devolutiva da Quality de 08/12.
// Regra de leitura: REAL = titulos reconhecidos (MOV_BO_TITRECONHECIDO='S'); NAO RECONHECIDOS
// ficam sempre separados (*_nr); GRUPO = whitelist interna (CH_GRUPO='S') fica fora das medias.
import { megaQuery, megaExec } from '../soap/mega.js';

async function adminOnly(req, reply) {
  if (req.user?.perm !== 'A') {
    return reply.code(403).send({ error: 'admin_only', message: 'Acesso restrito a administradores.' });
  }
}
const num = v => Number(v || 0);
const pct = (a, b) => b > 0 ? Math.round(a / b * 1000) / 10 : 0;
const fmtR = v => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtN = v => Number(v || 0).toLocaleString('pt-BR');
const qsafeN = v => { const n = parseInt(v, 10); return Number.isInteger(n) ? n : null; };

// whitelist interna do grupo (mesma lista do sql/57 e do modulo de credito)
const GRUPO = `(0,1,9,10,20,30,40,90,100,200,300,400,401,402,403,404,450,460,500,501,502,503,504,550,560,570,600,700,710,800,900,950,960,970,999,21574,21704,21703)`;
const SNAP_HOJE = `S.SNAP_DT = (SELECT MAX(SNAP_DT) FROM MEGA.CCS_TB_GFIN_FORN_SNAP)`;
const NOME = `NVL(G.AGN_ST_NOME, G.AGN_ST_FANTASIA)`;

// [11/12/2026 macmini] Filtros do BI (respostas da Quality as perguntas da devolutiva):
//   vis   = G (geral) | P (PRO: recibo, despesa sem nota, adiantamento, guia) | F (fiscal: titulo de nota de entrada no Mega - sql/69)
//   fil   = lista de filiais (vazio = todas) · grupo = S considera as empresas do grupo · folha = S so no Painel de Pagamentos
//   de/ate (YYYY-MM-DD) + base = V (vencimento, em dia util) | E (emissao) para titulos; pagamentos usam a data do pagamento.
// A folha (agentes 3152 FOLHA DE PAGAMENTO, 2842 13o SALARIO, 2846 FERIAS e TPD FOLHA) sai da visao de fornecedores (resposta 4).
const GRUPO_IDS = GRUPO.replace(/[()]/g, '').split(',').map(Number);
const FOLHA_IDS = [3152, 2842, 2846];
const FOLHA_AGN = `(${FOLHA_IDS.join(',')})`;
// [29/12/2026 macbook] Impostos, guias e encargos NAO sao fornecedores. Devolutiva da Quality de 15/12 (video): a visao PRO
// listava Receita Federal, Sefaz-PE e Sefaz-AP como fornecedores, porque "sem nota" englobava DARF, GNRE, GARE, IPVA, IR, ISS...
// Saem da visao de fornecedores como a folha (resposta 4 de 11/12) e entram so com fisco=S (Painel de Pagamentos marca por padrao).
// Titulo e fisco quando o TIPO DE DOCUMENTO e tributo/guia OU o AGENTE e orgao arrecadador / conta de imposto (pelo nome: a Receita
// Federal tem R$ 313 mil em DESDIVS e a Sefaz R$ 560 mil, que so a regra do tipo nao pegaria). Medido em 29/12: 19 agentes com saldo
// em aberto, R$ 2,3 mi. Padroes de nome conferidos um a um na base (UNIAO%, SIMPLES% e %FAZENDA% pegavam fornecedores de verdade).
const TPD_FISCO = `('DARF','GNRE','GNRE-DIFAL','GNRE-FCP','GNRE-FCPST','GNRE-NF','GNRE-ST','GARE','DAE10','GPS','DCTFWEB','IMPOSTO','IR','ISS','INSS','INSSPAT','CONTSOC','CSLL','PIS','COFINS','IOF','IPVA','FUNRURAL','SEST','SEST/SENAT')`;
const FISCO_NOMES = ['SECRETARIA%', '%SECRETARIA D% FAZENDA%', 'SEFAZ%', '%RECEITA FEDERAL%', 'PREFEITURA%', 'MUNICIPIO%', 'MUNICÍPIO%',
  'MINISTERIO%', 'MINISTÉRIO%', 'GOVERNO D%', 'ESTADO D%', 'TESOURO%', 'DETRAN%', 'FUNDO DE GAR%', 'FUNDO ESPECIAL%', 'FGTS%', 'INSS%',
  'ICMS%', 'ISS %', 'ISS-%', 'ISS(%', 'IPI (%', 'IRRF%', 'IRPJ%', 'CSRF%', 'CSLL%', 'COFINS%', 'PIS (%', 'FCP (%', 'DIFAL%', 'IPVA%', 'IOF%'];
const FISCO_AGN_SQL = `SELECT G9.AGN_IN_CODIGO FROM MEGA.GLO_AGENTES G9 WHERE ${FISCO_NOMES.map(x => `UPPER(G9.AGN_ST_NOME) LIKE '${x}'`).join(' OR ')}`;
const EH_FISCO = a => `(NVL(${a}.TPD_ST_CODIGO,'#') IN ${TPD_FISCO} OR ${a}.AGN_IN_CODIGO IN (${FISCO_AGN_SQL}))`;
const DOCF = a => `MEGA.CCS_F_GFIN_DOCFISCAL(${a}.ORG_TAB_IN_CODIGO,${a}.ORG_PAD_IN_CODIGO,${a}.ORG_IN_CODIGO,${a}.ORG_TAU_ST_CODIGO,${a}.MOV_TAB_IN_CODIGO,${a}.MOV_SEQ_IN_CODIGO,${a}.MOV_IN_NUMLANCTO)`;
const DVx = a => `MEGA.CCS_F_GFIN_DIA_UTIL(NVL(${a}.MOV_DT_PRORROGADO,${a}.MOV_DT_VENCTO))`;
// mesma regra do CCS_F_GFIN_DOCFISCAL em forma de EXISTS (semi-join): usada no FILTRO, que o Oracle resolve em conjunto
// (a funcao linha a linha levava ~19 s em 12 meses de pagamentos; a funcao fica so para exibir a sigla).
const EXISTE_NF = a => `EXISTS (SELECT 1 FROM MEGA.FIN_CONTASPAGAR P9, MEGA.FIN_FATURAPAGAR F9, MEGA.EST_RECEBIMENTO R9
   WHERE P9.ORG_TAB_IN_CODIGO = ${a}.ORG_TAB_IN_CODIGO AND P9.ORG_PAD_IN_CODIGO = ${a}.ORG_PAD_IN_CODIGO AND P9.ORG_IN_CODIGO = ${a}.ORG_IN_CODIGO
     AND P9.ORG_TAU_ST_CODIGO = ${a}.ORG_TAU_ST_CODIGO AND P9.MOV_TAB_IN_CODIGO = ${a}.MOV_TAB_IN_CODIGO AND P9.MOV_SEQ_IN_CODIGO = ${a}.MOV_SEQ_IN_CODIGO
     AND P9.MOV_IN_NUMLANCTO = ${a}.MOV_IN_NUMLANCTO
     AND F9.ORG_TAB_IN_CODIGO = P9.ORG_TAB_IN_CODIGO AND F9.ORG_PAD_IN_CODIGO = P9.ORG_PAD_IN_CODIGO AND F9.ORG_IN_CODIGO = P9.ORG_IN_CODIGO
     AND F9.ORG_TAU_ST_CODIGO = P9.ORG_TAU_ST_CODIGO AND F9.AGN_TAB_IN_CODIGO = P9.AGN_TAB_IN_CODIGO AND F9.AGN_PAD_IN_CODIGO = P9.AGN_PAD_IN_CODIGO
     AND F9.AGN_IN_CODIGO = P9.AGN_IN_CODIGO AND F9.AGN_TAU_ST_CODIGO = P9.AGN_TAU_ST_CODIGO AND F9.FPA_TPD_ST_CODIGO = P9.FPA_TPD_ST_CODIGO
     AND F9.SER_TAB_IN_CODIGO = P9.SER_TAB_IN_CODIGO AND F9.SER_ST_CODIGO = P9.SER_ST_CODIGO AND F9.SER_IN_SEQUENCIA = P9.SER_IN_SEQUENCIA
     AND F9.FPA_IN_NUMERO = P9.FPA_IN_NUMERO AND F9.FPA_IN_CONTADOR = P9.FPA_IN_CONTADOR AND F9.RCB_ST_NOTA IS NOT NULL
     AND R9.ORG_TAB_IN_CODIGO = F9.ORG_TAB_IN_CODIGO AND R9.ORG_PAD_IN_CODIGO = F9.ORG_PAD_IN_CODIGO AND R9.ORG_IN_CODIGO = F9.ORG_IN_CODIGO
     AND R9.ORG_TAU_ST_CODIGO = F9.ORG_TAU_ST_CODIGO AND R9.AGN_TAB_IN_CODIGO = F9.AGN_TAB_IN_CODIGO AND R9.AGN_PAD_IN_CODIGO = F9.AGN_PAD_IN_CODIGO
     AND R9.AGN_IN_CODIGO = F9.AGN_IN_CODIGO AND R9.AGN_TAU_ST_CODIGO = F9.AGN_TAU_ST_CODIGO AND R9.RCB_ST_NOTA = F9.RCB_ST_NOTA)`;
const DT_ISO = /^\d{4}-\d{2}-\d{2}$/;
export function filtro(qs = {}) {
  const vis = ['P', 'F'].includes(qs.vis) ? qs.vis : 'G';
  const fils = [...new Set(String(qs.fil || '').split(',').map(qsafeN).filter(n => n != null))].slice(0, 200);
  const de = DT_ISO.test(qs.de || '') ? qs.de : null, ate = DT_ISO.test(qs.ate || '') ? qs.ate : null;
  return { vis, fils, grupo: qs.grupo === 'S', folha: qs.folha === 'S', fisco: qs.fisco === 'S', de, ate, base: qs.base === 'E' ? 'E' : 'V' };
}
// condicao de titulo (alias a = FIN_VW_CONTASPAGAR ou FIN_MOVIMENTO). periodo:false quando o periodo vale para outra data (pagamento).
function wTit(f, a = 'C', { periodo = true } = {}) {
  const w = [`NVL(${a}.TPD_ST_CODIGO,'#') <> 'PREVPDC'`];
  if (!f.folha) w.push(`NVL(${a}.TPD_ST_CODIGO,'#') <> 'FOLHA' AND ${a}.AGN_IN_CODIGO NOT IN ${FOLHA_AGN}`);
  if (!f.fisco) w.push(`NOT ${EH_FISCO(a)}`);
  if (!f.grupo) w.push(`${a}.AGN_IN_CODIGO NOT IN ${GRUPO}`);
  if (f.fils.length) w.push(`${a}.FIL_IN_CODIGO IN (${f.fils.join(',')})`);
  if (f.vis === 'F') w.push(EXISTE_NF(a));
  if (f.vis === 'P') w.push(`NOT ${EXISTE_NF(a)}`);
  if (periodo && (f.de || f.ate)) {
    const col = f.base === 'E' ? `TRUNC(${a}.MOV_DT_DATADOCTO)` : DVx(a);
    if (f.de) w.push(`${col} >= DATE '${f.de}'`);
    if (f.ate) w.push(`${col} <= DATE '${f.ate}'`);
  }
  return w.join(' AND ');
}
// periodo de pagamento (alias b = baixa). Sem periodo: 12 meses fechados + mes corrente (igual ao painel antigo).
function wPagPeriodo(f, b = 'B') {
  if (!f.de && !f.ate) return `${b}.MOV_DT_DATADOCTO >= ADD_MONTHS(TRUNC(SYSDATE,'MM'), -11) AND ${b}.MOV_DT_DATADOCTO < TRUNC(SYSDATE) + 1`;
  return [f.de ? `${b}.MOV_DT_DATADOCTO >= DATE '${f.de}'` : null, f.ate ? `${b}.MOV_DT_DATADOCTO < DATE '${f.ate}' + 1` : null].filter(Boolean).join(' AND ');
}
const dBR = d => d.split('-').reverse().join('/');
function descreveFiltro(f) {
  const p = [{ G: 'Visão geral', P: 'Visão PRO', F: 'Visão fiscal' }[f.vis]];
  p.push(f.fils.length ? `filial ${f.fils.join(', ')}` : 'todas as filiais');
  if (f.grupo) p.push('com empresas do grupo');
  if (f.fisco) p.push('com impostos e encargos');
  if (f.de || f.ate) p.push(`${f.base === 'E' ? 'emissão' : 'vencimento'} ${f.de ? 'de ' + dBR(f.de) : ''}${f.ate ? ' até ' + dBR(f.ate) : ''}`);
  return p.join(', ');
}

export default async function pagamentosRoutes(app) {
  const guard = { preHandler: [app.authenticate] };

  // [11/12/2026 macmini] Filiais com contas a pagar (seletor de empresa/filial do BI)
  // [29/12/2026 macbook] Agrupadas por EMPRESA = CNPJ raiz (Quality 09.508.322 = 100+200; Freedom 35.623.534 = 400, 401-404, 450, 460).
  // Unidades "Pro" tem CNPJ ficticio (11111111, 501, 570...): viram a empresa PRO-FREEDOM pelo nome; o resto e empresa de uma filial.
  // Devolutiva da Quality de 15/12, topico 2: "selecionar empresa (agrupando ou nao) x grupo". Filial = agente TAB 53 / PAD 1. Cache 1 h.
  let filiaisCache = null, filiaisEm = 0;
  async function listaFiliais() {
    if (filiaisCache && Date.now() - filiaisEm < 3600000) return filiaisCache;
    const rows = await megaQuery(`
      SELECT F.FIL_IN_CODIGO AS FIL, SUBSTR(NVL(A.AGN_ST_FANTASIA, A.AGN_ST_NOME),1,60) AS NOME, SUBSTR(A.AGN_ST_NOME,1,60) AS RAZAO, A.AGN_ST_CGC AS CNPJ
        FROM (SELECT DISTINCT FIL_IN_CODIGO FROM MEGA.FIN_VW_CONTASPAGAR WHERE SALDO_EM_ABERTO > 0
              UNION SELECT DISTINCT T.FIL_IN_CODIGO FROM MEGA.FIN_MOVIMENTO T, MEGA.FIN_REFERENCIAFIN R
                     WHERE R.REF_ST_TIPO = 'BXCPA' AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO AND T.MOV_DT_DATADOCTO >= ADD_MONTHS(TRUNC(SYSDATE), -24)) F,
             MEGA.GLO_AGENTES A
       WHERE A.AGN_TAB_IN_CODIGO (+) = 53 AND A.AGN_PAD_IN_CODIGO (+) = 1 AND A.AGN_IN_CODIGO (+) = F.FIL_IN_CODIGO
       ORDER BY F.FIL_IN_CODIGO`);
    const base = rows.map(r => {
      const fil = num(r.FIL), dig = String(r.CNPJ || '').replace(/\D/g, ''), nome = r.NOME || `Filial ${fil}`, razao = r.RAZAO || nome;
      const cnpjOk = dig.length === 14;
      const empresa_id = cnpjOk ? dig.slice(0, 8) : (/PRO[ -]?FREEDOM/i.test(`${nome} ${razao}`) ? 'PRO-FREEDOM' : `F${fil}`);
      return { fil_id: fil, nome, razao, cnpj: cnpjOk ? dig.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : null, ordem: cnpjOk ? dig.slice(8, 12) : null, empresa_id };
    });
    const grupos = new Map();
    for (const f of base) { const g = grupos.get(f.empresa_id) || []; g.push(f); grupos.set(f.empresa_id, g); }
    for (const [id, g] of grupos) {
      const matriz = g.find(x => x.ordem === '0001') || g[0];
      const nomeEmp = id === 'PRO-FREEDOM' ? 'PRO FREEDOM (lojas e CD)' : (g.length > 1 ? matriz.razao : matriz.nome);
      for (const f of g) { f.empresa_nome = nomeEmp; f.qt_filiais = g.length; }
    }
    base.sort((a, b) => a.empresa_nome.localeCompare(b.empresa_nome, 'pt-BR') || a.fil_id - b.fil_id);
    filiaisCache = base; filiaisEm = Date.now();
    return base;
  }
  app.get('/pagamentos/filiais', guard, async () => listaFiliais());

  // Painel Executivo --------------------------------------------------------
  // [11/12/2026 macmini] AO VIVO e com filtros (visao PRO/Fiscal/Geral, filiais, grupo, periodo). Os titulos em aberto vem
  // agregados por fornecedor x filial x reconhecido x fiscal x dias ate o vencimento (D, cortado em -181..91); o resto e somado aqui.
  app.get('/pagamentos/painel', guard, async (req) => {
    const f = filtro(req.query);
    const fg = { ...f, grupo: true };     // traz o grupo junto e separa aqui (cartao "Empresas do grupo")
    const [linR, nomR, evolR, recR, mesR, fiscoR, filsR] = await Promise.all([
      megaQuery(`
        SELECT C.AGN_IN_CODIGO AS AGN, C.FIL_IN_CODIGO AS FIL, NVL(C.MOV_BO_TITRECONHECIDO,'N') AS REC,
               CASE WHEN ${DOCF('C')} IS NULL THEN 'P' ELSE 'F' END AS FIS,
               GREATEST(LEAST(${DVx('C')} - TRUNC(SYSDATE), 91), -181) AS D,
               SUM(C.SALDO_EM_ABERTO) AS VL, COUNT(*) AS QT, MIN(${DVx('C')} - TRUNC(SYSDATE)) AS DMIN,
               SUM(CASE WHEN C.MOV_DT_PRORROGADO IS NOT NULL AND TRUNC(C.MOV_DT_PRORROGADO) <> TRUNC(C.MOV_DT_VENCTO) THEN 1 ELSE 0 END) AS QP
          FROM MEGA.FIN_VW_CONTASPAGAR C
         WHERE C.SALDO_EM_ABERTO > 0 AND ${wTit(fg, 'C')}
         GROUP BY C.AGN_IN_CODIGO, C.FIL_IN_CODIGO, NVL(C.MOV_BO_TITRECONHECIDO,'N'), CASE WHEN ${DOCF('C')} IS NULL THEN 'P' ELSE 'F' END,
                  GREATEST(LEAST(${DVx('C')} - TRUNC(SYSDATE), 91), -181)`),
      megaQuery(`SELECT SC.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, SC.SCORE, SC.CLASSE FROM MEGA.CCS_TB_GFIN_FORN_SCORE SC, MEGA.GLO_AGENTES G WHERE G.AGN_IN_CODIGO (+) = SC.AGN_IN_CODIGO`),
      // tendencia: fotografia diaria (por fornecedor) - so respeita folha e grupo; PRO/Fiscal, filial e periodo nao existem na fotografia
      megaQuery(`
        SELECT TO_CHAR(SNAP_DT,'YYYY-MM-DD') AS DT, SUM(SALDO_TOTAL) AS VL_TOTAL, SUM(SALDO_VENCIDO) AS VL_VENCIDO,
               SUM(SALDO_NR) AS VL_NR, ROUND(AVG(SCORE)) AS SCORE_MEDIO
          FROM MEGA.CCS_TB_GFIN_FORN_SNAP
         WHERE SNAP_DT >= TRUNC(SYSDATE) - 90 AND AGN_IN_CODIGO NOT IN ${FOLHA_AGN} ${f.grupo ? '' : `AND CH_GRUPO = 'N'`}
         GROUP BY SNAP_DT ORDER BY SNAP_DT`),
      // recebimento previsto 30 dias (contas a receber, clientes externos do modulo de credito) para o gap de caixa
      megaQuery(`
        SELECT SUM(CASE WHEN C.MOV_DT_PRORROGADO >= TRUNC(SYSDATE) AND C.MOV_DT_PRORROGADO < TRUNC(SYSDATE)+30 THEN C.SALDO_EM_ABERTO ELSE 0 END) AS J30,
               SUM(CASE WHEN C.MOV_DT_PRORROGADO >= TRUNC(SYSDATE) AND C.MOV_DT_PRORROGADO < TRUNC(SYSDATE)+7  THEN C.SALDO_EM_ABERTO ELSE 0 END) AS J7
          FROM MEGA.FIN_VW_CONTASRECEBER C,
               (SELECT AGN_IN_CODIGO, CH_INTERNO, CH_GRUPO_ISENTO FROM MEGA.CCS_TB_GFIN_CARTEIRA_SNAP
                 WHERE SNAP_DT = (SELECT MAX(SNAP_DT) FROM MEGA.CCS_TB_GFIN_CARTEIRA_SNAP)) X
         WHERE X.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO
           AND C.SALDO_EM_ABERTO > 0 AND C.TPD_ST_CODIGO NOT IN ('PDV')
           AND NVL(X.CH_INTERNO,'N') = 'N' AND NVL(X.CH_GRUPO_ISENTO,'N') = 'N'
           ${f.fils.length ? `AND C.FIL_IN_CODIGO IN (${f.fils.join(',')})` : ''}`),
      // pagamentos realizados por mes no periodo (padrao 12 meses) + comportamento (atraso em dia util)
      megaQuery(`
        SELECT TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM') AS MES, COUNT(*) AS QT, SUM(B.MOV_RE_VALOR) AS VL,
               SUM(CASE WHEN TRUNC(B.MOV_DT_DATADOCTO) <= ${DVx('T')} THEN 1 ELSE 0 END) AS QT_PRAZO,
               SUM(GREATEST(TRUNC(B.MOV_DT_DATADOCTO) - ${DVx('T')}, 0)) AS SOMA_ATRASO
          FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
         WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
           AND ${wTit(f, 'T', { periodo: false })} AND ${wPagPeriodo(f, 'B')}
         GROUP BY TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM') ORDER BY 1`),
      // [29/12/2026] impostos, guias e encargos (fora dos numeros, salvo fisco=S): cartao proprio, como o do grupo
      megaQuery(`
        SELECT COUNT(DISTINCT C.AGN_IN_CODIGO) AS QTA, COUNT(*) AS QT, SUM(C.SALDO_EM_ABERTO) AS VL,
               SUM(CASE WHEN ${DVx('C')} < TRUNC(SYSDATE) THEN C.SALDO_EM_ABERTO ELSE 0 END) AS VENC
          FROM MEGA.FIN_VW_CONTASPAGAR C
         WHERE C.SALDO_EM_ABERTO > 0 AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'S' AND ${wTit({ ...f, fisco: true }, 'C')} AND ${EH_FISCO('C')}`),
      listaFiliais()
    ]);
    const fiscoT = fiscoR[0] || {};
    const mapFil = new Map(filsR.map(x => [x.fil_id, x]));

    const nomes = new Map(nomR.map(r => [num(r.AGN), r]));
    const grpSet = new Set(GRUPO_IDS);
    const L = linR.map(r => ({ agn: num(r.AGN), fil: num(r.FIL), rec: r.REC === 'S', fis: r.FIS, d: num(r.D), vl: num(r.VL), qt: num(r.QT), dmin: num(r.DMIN), qp: num(r.QP), grp: grpSet.has(num(r.AGN)) }));
    const dentro = L.filter(l => f.grupo || !l.grp);           // o que entra nos numeros
    const real = dentro.filter(l => l.rec);
    const soma = (arr, cond = () => true) => arr.reduce((x, l) => x + (cond(l) ? l.vl : 0), 0);
    const venc = l => l.d < 0, aVen = l => l.d >= 0;
    const vlTotal = soma(real), vlVenc = soma(real, venc), vlAv = soma(real, aVen);
    const av7 = soma(real, l => l.d >= 0 && l.d < 7), av30 = soma(real, l => l.d >= 0 && l.d < 30);
    const av60 = soma(real, l => l.d >= 30 && l.d < 60), av90 = soma(real, l => l.d >= 60 && l.d < 90), av90p = soma(real, l => l.d >= 90);
    const aging = { d1_30: soma(real, l => l.d < 0 && l.d >= -30), d31_60: soma(real, l => l.d <= -31 && l.d >= -60), d61_90: soma(real, l => l.d <= -61 && l.d >= -90),
                    d91_180: soma(real, l => l.d <= -91 && l.d >= -180), d180p: soma(real, l => l.d < -180) };
    // por fornecedor (real)
    const porAgn = new Map();
    for (const l of real) {
      const a = porAgn.get(l.agn) || { agn: l.agn, total: 0, venc: 0, av30: 0, dmin: 99999 };
      a.total += l.vl; if (l.d < 0) a.venc += l.vl; if (l.d >= 0 && l.d < 30) a.av30 += l.vl; a.dmin = Math.min(a.dmin, l.dmin);
      porAgn.set(l.agn, a);
    }
    const agns = [...porAgn.values()];
    const porClasse = {};
    for (const a of agns) { const c = nomes.get(a.agn)?.CLASSE || '?'; porClasse[c] = porClasse[c] || { qt: 0, vl_total: 0, vl_vencido: 0 }; porClasse[c].qt++; porClasse[c].vl_total += a.total; porClasse[c].vl_vencido += a.venc; }
    const scores = agns.map(a => nomes.get(a.agn)?.SCORE).filter(s => s != null).map(num);
    const top = agns.filter(a => a.venc > 0).sort((a, b) => b.venc - a.venc).slice(0, 10);
    // nao reconhecidos, grupo, PRO x Fiscal
    const nr = dentro.filter(l => !l.rec);
    const grupoL = L.filter(l => l.grp);
    const grupoAgn = new Set(grupoL.map(l => l.agn));
    const fisc = { F: { vl: soma(real, l => l.fis === 'F'), venc: soma(real, l => l.fis === 'F' && l.d < 0), qt: real.filter(l => l.fis === 'F').reduce((x, l) => x + l.qt, 0) },
                   P: { vl: soma(real, l => l.fis === 'P'), venc: soma(real, l => l.fis === 'P' && l.d < 0), qt: real.filter(l => l.fis === 'P').reduce((x, l) => x + l.qt, 0) } };
    // filial
    const porFil = new Map();
    for (const l of dentro) {
      const x = porFil.get(l.fil) || { fil_id: l.fil, agn: new Set(), vl_total: 0, vl_vencido: 0, vl_nr: 0, aging: { d1_30: 0, d31_60: 0, d61_90: 0, d90p: 0 } };
      if (!l.rec) x.vl_nr += l.vl;
      else {
        x.agn.add(l.agn); x.vl_total += l.vl;
        if (l.d < 0) { x.vl_vencido += l.vl; const k = l.d >= -30 ? 'd1_30' : l.d >= -60 ? 'd31_60' : l.d >= -90 ? 'd61_90' : 'd90p'; x.aging[k] += l.vl; }
      }
      porFil.set(l.fil, x);
    }
    // [29/12/2026] por EMPRESA (CNPJ raiz): a Quality pediu "selecionar empresa (agrupando ou nao)". Fornecedores distintos por empresa.
    const porEmp = new Map();
    for (const l of dentro) {
      const fi = mapFil.get(l.fil), eid = fi?.empresa_id || `F${l.fil}`;
      const x = porEmp.get(eid) || { empresa_id: eid, empresa_nome: fi?.empresa_nome || `Filial ${l.fil}`, filiais: new Set(), agn: new Set(), vl_total: 0, vl_vencido: 0, vl_nr: 0, aging: { d1_30: 0, d31_60: 0, d61_90: 0, d90p: 0 } };
      x.filiais.add(l.fil);
      if (!l.rec) x.vl_nr += l.vl;
      else {
        x.agn.add(l.agn); x.vl_total += l.vl;
        if (l.d < 0) { x.vl_vencido += l.vl; const k = l.d >= -30 ? 'd1_30' : l.d >= -60 ? 'd31_60' : l.d >= -90 ? 'd61_90' : 'd90p'; x.aging[k] += l.vl; }
      }
      porEmp.set(eid, x);
    }
    // semanas (a vencer, real)
    const semanas = []; for (let i = 0; i < 8; i++) { const ls = real.filter(l => l.d >= i * 7 && l.d < (i + 1) * 7); semanas.push({ semana: i + 1, vl: soma(ls), qt: ls.reduce((x, l) => x + l.qt, 0) }); }
    const rec = recR[0] || {};
    const pgVl = mesR.reduce((x, r) => x + num(r.VL), 0), pgQt = mesR.reduce((x, r) => x + num(r.QT), 0);
    const pgPrazo = mesR.reduce((x, r) => x + num(r.QT_PRAZO), 0), pgAtr = mesR.reduce((x, r) => x + num(r.SOMA_ATRASO), 0);
    const pctPrazo = pgQt ? Math.round(pgPrazo / pgQt * 1000) / 10 : 0, atrMed = pgQt ? Math.round(pgAtr / pgQt * 10) / 10 : 0;
    const qtProrr = real.reduce((x, l) => x + l.qp, 0);
    const d180 = aging.d180p, agTot = vlVenc;

    const resumo = [];
    resumo.push(`${descreveFiltro(f)}: contas a pagar real (títulos reconhecidos) de ${fmtR(vlTotal)} em ${porAgn.size} fornecedores. Desse valor, ${fmtR(vlVenc)} (${pct(vlVenc, vlTotal)}%) já venceu e ${fmtR(vlAv)} está a vencer.`);
    resumo.push(`Fiscal (com nota no Mega): ${fmtR(fisc.F.vl)}, ${fmtR(fisc.F.venc)} vencido. PRO (recibo, despesa sem nota, adiantamento): ${fmtR(fisc.P.vl)}, ${fmtR(fisc.P.venc)} vencido. A folha de pagamento não entra na visão de fornecedores. ${f.fisco ? 'Impostos, guias e encargos estão somados nos números.' : `Impostos, guias e encargos (${fmtR(num(fiscoT.VL))} em ${num(fiscoT.QTA)} órgãos e contas de tributo) ficam fora da visão de fornecedores; marque "considerar impostos e encargos" para somar.`}`);
    resumo.push(`Compromisso da semana: ${fmtR(vlVenc)} já vencidos mais ${fmtR(av7)} que vencem em 7 dias. Nos próximos 30 dias vencem ${fmtR(av30)}; somados ao vencido dão ${fmtR(vlVenc + av30)} contra ${fmtR(num(rec.J30))} de recebimento previsto de clientes externos.`);
    if (agTot > 0) resumo.push(`Do vencido, ${fmtR(d180)} (${pct(d180, agTot)}%) tem mais de 180 dias e ${fmtR(aging.d1_30)} venceu nos últimos 30 dias. Vencido antigo em volume indica títulos que precisam de revisão no Mega (baixa ou ajuste), não de caixa.`);
    resumo.push(`Pagamentos ${f.de || f.ate ? 'no período' : 'nos últimos 12 meses'}: ${fmtR(pgVl)} em ${pgQt} títulos, ${pctPrazo}% até o vencimento (dia útil), atraso médio de ${atrMed} dias. ${qtProrr} títulos em aberto já foram prorrogados.`);
    if (top[0]) resumo.push(`Maior credor vencido: ${nomes.get(top[0].agn)?.FORN || 'Fornecedor ' + top[0].agn} com ${fmtR(top[0].venc)} vencidos. Os 10 maiores concentram ${fmtR(top.reduce((x, a) => x + a.venc, 0))} do vencido. Clique em qualquer número para ver os títulos.`);

    return {
      snap_dt: new Date().toISOString().slice(0, 10), filtro: f, resumo,
      kpi: {
        qt_fornecedores: porAgn.size, qt_com_vencido: agns.filter(a => a.venc > 0).length,
        vl_total: vlTotal, vl_vencido: vlVenc, vl_avencer: vlAv, pct_vencido: pct(vlVenc, vlTotal),
        vl_semana: vlVenc + av7, av7, av30, av60, av90,
        vl_nr: soma(nr), venc_nr: soma(nr, venc), qt_nr: nr.reduce((x, l) => x + l.qt, 0),
        qt_prorrogados: qtProrr, score_medio: scores.length ? Math.round(scores.reduce((x, s) => x + s, 0) / scores.length) : 0,
        pago_12m: pgVl, qt_pag_12m: pgQt, atraso_medio_12m: atrMed, pct_prazo_12m: pctPrazo
      },
      fiscal: { fiscal: fisc.F, pro: fisc.P },
      grupo: { incluido: f.grupo, qt: grupoAgn.size, vl_total: soma(grupoL, l => l.rec), vl_vencido: soma(grupoL, l => l.rec && l.d < 0), vl_nr: soma(grupoL, l => !l.rec) },
      fisco: { incluido: f.fisco, qt_agentes: num(fiscoT.QTA), qt: num(fiscoT.QT), vl_total: num(fiscoT.VL), vl_vencido: num(fiscoT.VENC) },
      aging,
      aging_avencer: { d0_30: av30, d31_60: av60, d61_90: av90, d90p: av90p },
      por_classe: porClasse,
      evolucao: evolR.map(r => ({ data: r.DT, vl_total: num(r.VL_TOTAL), vl_vencido: num(r.VL_VENCIDO), vl_nr: num(r.VL_NR), score_medio: num(r.SCORE_MEDIO), pct_vencido: pct(num(r.VL_VENCIDO), num(r.VL_TOTAL)) })),
      forecast: { semanas },
      caixa: { desembolso_7: vlVenc + av7, recebimento_7: num(rec.J7), desembolso_30: vlVenc + av30, recebimento_30: num(rec.J30), gap_30: num(rec.J30) - (vlVenc + av30) },
      por_filial: [...porFil.values()].map(x => ({ fil_id: x.fil_id, nome: mapFil.get(x.fil_id)?.nome || null, empresa_id: mapFil.get(x.fil_id)?.empresa_id || `F${x.fil_id}`,
        empresa_nome: mapFil.get(x.fil_id)?.empresa_nome || null, qt_fornecedores: x.agn.size, vl_total: x.vl_total, vl_vencido: x.vl_vencido, pct_vencido: pct(x.vl_vencido, x.vl_total),
        vl_nr: x.vl_nr, vl_avencer: x.vl_total - x.vl_vencido, aging: x.aging })).sort((a, b) => b.vl_vencido - a.vl_vencido),
      por_empresa: [...porEmp.values()].map(x => ({ empresa_id: x.empresa_id, empresa_nome: x.empresa_nome, filiais: [...x.filiais].sort((a, b) => a - b), qt_filiais: x.filiais.size,
        qt_fornecedores: x.agn.size, vl_total: x.vl_total, vl_vencido: x.vl_vencido, pct_vencido: pct(x.vl_vencido, x.vl_total),
        vl_nr: x.vl_nr, vl_avencer: x.vl_total - x.vl_vencido, aging: x.aging })).sort((a, b) => b.vl_vencido - a.vl_vencido),
      top_credores: top.map(a => { const n = nomes.get(a.agn); return { agn_id: a.agn, fornecedor: n?.FORN || `Fornecedor ${a.agn}`, vl_total: a.total, vl_vencido: a.venc,
        maior_atraso: Math.max(0, -a.dmin), av30: a.av30, score: n?.SCORE != null ? num(n.SCORE) : null, classe: n?.CLASSE || null }; }),
      pagamentos_mes: mesR.map(r => ({ mes: r.MES, qt: num(r.QT), vl: num(r.VL) }))
    };
  });

  // Carteira de fornecedores -----------------------------------------------
  // [11/12/2026 macmini] saldo, pagamentos e compras AO VIVO com os filtros do BI; score/classe/componentes continuam da tabela de score
  // (calculo diario). Folha fora. Grupo so com grupo=S.
  app.get('/pagamentos/carteira', guard, async (req) => {
    const f = filtro(req.query);
    const fg = { ...f, grupo: true };
    const filPed = f.fils.length ? `AND P.FIL_IN_CODIGO IN (${f.fils.join(',')})` : '';
    const perPed = (f.de || f.ate) ? `${f.de ? `AND P.PDC_DT_EMISSAO >= DATE '${f.de}'` : ''} ${f.ate ? `AND P.PDC_DT_EMISSAO < DATE '${f.ate}' + 1` : ''}` : `AND P.PDC_DT_EMISSAO >= ADD_MONTHS(TRUNC(SYSDATE), -12)`;
    const [scR, abR, pgR, cpR, fiR] = await Promise.all([
      megaQuery(`
        SELECT SC.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN,
               SC.SCORE, SC.CLASSE, SC.C_DEPENDENCIA, SC.C_EXPOSICAO, SC.C_COMPORTAMENTO, SC.C_CONDICOES, SC.C_CADASTRO,
               SC.QT_ITENS_12M, SC.QT_ITENS_EXCL, SC.MEDIA_ALT, SC.VL_JUROS_12M, SC.VL_DESC_12M, SC.PRAZO_NEG_MEDIO, SC.CH_STATUS_CGC,
               TO_CHAR(SC.DT_ULT_ATU_CAD,'YYYY-MM-DD') AS DT_ULT_ATU_CAD, SC.PCT_NR, TO_CHAR(SC.DT_CALCULO,'YYYY-MM-DD HH24:MI') AS DT_CALCULO
          FROM MEGA.CCS_TB_GFIN_FORN_SCORE SC, MEGA.GLO_AGENTES G
         WHERE G.AGN_IN_CODIGO (+) = SC.AGN_IN_CODIGO AND SC.AGN_IN_CODIGO NOT IN ${FOLHA_AGN}`),
      megaQuery(`
        SELECT AGN, SUM(CASE WHEN REC='S' THEN S ELSE 0 END) AS SALDO, SUM(CASE WHEN REC='S' AND D < 0 THEN S ELSE 0 END) AS VENC,
               SUM(CASE WHEN REC='S' AND D >= 0 AND D < 7 THEN S ELSE 0 END) AS AV7, SUM(CASE WHEN REC='S' AND D >= 0 AND D < 30 THEN S ELSE 0 END) AS AV30,
               SUM(CASE WHEN REC='S' AND D < -180 THEN S ELSE 0 END) AS V180, SUM(CASE WHEN REC='S' THEN 1 ELSE 0 END) AS QT,
               SUM(CASE WHEN REC='S' AND D < 0 THEN 1 ELSE 0 END) AS QTV, NVL(MAX(CASE WHEN REC='S' AND D < 0 THEN -D END),0) AS MAIOR,
               SUM(CASE WHEN REC='N' THEN S ELSE 0 END) AS NR, SUM(CASE WHEN REC='N' THEN 1 ELSE 0 END) AS QTNR, SUM(PR) AS QTPR,
               SUM(CASE WHEN REC='S' AND FIS='F' THEN S ELSE 0 END) AS SALDO_F
          FROM (SELECT C.AGN_IN_CODIGO AGN, NVL(C.MOV_BO_TITRECONHECIDO,'N') REC, C.SALDO_EM_ABERTO S, ${DVx('C')} - TRUNC(SYSDATE) D,
                       ${f.vis === 'G' ? `CASE WHEN ${DOCF('C')} IS NULL THEN 'P' ELSE 'F' END` : `'${f.vis}'`} FIS,
                       CASE WHEN C.MOV_DT_PRORROGADO IS NOT NULL AND TRUNC(C.MOV_DT_PRORROGADO) <> TRUNC(C.MOV_DT_VENCTO) THEN 1 ELSE 0 END PR
                  FROM MEGA.FIN_VW_CONTASPAGAR C WHERE C.SALDO_EM_ABERTO > 0 AND ${wTit(fg, 'C')})
         GROUP BY AGN`),
      megaQuery(`
        SELECT T.AGN_IN_CODIGO AS AGN, SUM(B.MOV_RE_VALOR) AS VL, COUNT(*) AS QT,
               SUM(CASE WHEN TRUNC(B.MOV_DT_DATADOCTO) <= ${DVx('T')} THEN 1 ELSE 0 END) AS QT_PRAZO,
               SUM(GREATEST(TRUNC(B.MOV_DT_DATADOCTO) - ${DVx('T')}, 0)) AS SOMA_ATRASO
          FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
         WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
           AND ${wTit(fg, 'T', { periodo: false })} AND ${wPagPeriodo(f, 'B')}
         GROUP BY T.AGN_IN_CODIGO`),
      megaQuery(`
        SELECT P.AGN_IN_CODIGO AS AGN, SUM(P.PDC_RE_TOTALPEDIDO) AS VL, COUNT(*) AS QT
          FROM MEGA.EST_PEDCOMPRAS P
         WHERE P.PDC_ST_SITUACAO NOT IN ('PC','PR') ${filPed} ${perPed}
         GROUP BY P.AGN_IN_CODIGO`),
      // [29/12/2026] orgaos arrecadadores / contas de imposto: fora da lista quando fisco nao esta marcado (igual a folha)
      f.fisco ? Promise.resolve([]) : megaQuery(`SELECT AGN_IN_CODIGO AS AGN FROM (${FISCO_AGN_SQL})`)
    ]);
    const ab = new Map(abR.map(r => [num(r.AGN), r])), pg = new Map(pgR.map(r => [num(r.AGN), r])), cp = new Map(cpR.map(r => [num(r.AGN), r]));
    const sc = new Map(scR.map(r => [num(r.AGN), r]));
    const ids = new Set([...sc.keys(), ...ab.keys()]);
    for (const id of FOLHA_IDS) ids.delete(id);
    for (const r of fiR) ids.delete(num(r.AGN));
    // nomes de quem tem saldo e nao tem score (raro): busca
    const semNome = [...ab.keys()].filter(id => !sc.has(id));
    const extra = semNome.length ? await megaQuery(`SELECT G.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN FROM MEGA.GLO_AGENTES G WHERE G.AGN_IN_CODIGO IN (${semNome.slice(0, 900).join(',')})`) : [];
    const extraN = new Map(extra.map(r => [num(r.AGN), r.FORN]));
    const totPago = pgR.reduce((x, r) => x + num(r.VL), 0), totComp = cpR.reduce((x, r) => x + num(r.VL), 0);
    const grpSet = new Set(GRUPO_IDS);
    const fornecedores = [...ids].map(id => {
      const s = sc.get(id) || {}, a = ab.get(id) || {}, p = pg.get(id) || {}, c = cp.get(id) || {};
      const qtPag = num(p.QT);
      return {
        agn_id: id, fornecedor: s.FORN || extraN.get(id) || `Fornecedor ${id}`,
        score: s.SCORE != null ? num(s.SCORE) : null, classe: s.CLASSE || null,
        componentes: { dependencia: num(s.C_DEPENDENCIA), exposicao: num(s.C_EXPOSICAO), comportamento: num(s.C_COMPORTAMENTO), condicoes: num(s.C_CONDICOES), cadastro: num(s.C_CADASTRO) },
        saldo_total: num(a.SALDO), saldo_vencido: num(a.VENC), saldo_avencer: num(a.SALDO) - num(a.VENC), saldo_fiscal: num(a.SALDO_F), saldo_pro: num(a.SALDO) - num(a.SALDO_F),
        qt_tit_total: num(a.QT), qt_tit_vencidos: num(a.QTV), maior_atraso_dias: num(a.MAIOR),
        av7: num(a.AV7), av30: num(a.AV30), vl_180p: num(a.V180), saldo_nr: num(a.NR), qt_nr: num(a.QTNR), qt_prorrogados: num(a.QTPR),
        grupo: grpSet.has(id),
        pago_12m: num(p.VL), qt_pag_12m: qtPag,
        atraso_medio_12m: qtPag ? Math.round(num(p.SOMA_ATRASO) / qtPag * 10) / 10 : 0,
        pct_prazo_12m: qtPag ? Math.round(num(p.QT_PRAZO) / qtPag * 1000) / 10 : 0,
        share_12m: totPago ? Math.round(num(p.VL) / totPago * 10000) / 100 : 0,
        compras_12m: num(c.VL), qt_ped_12m: num(c.QT), share_compras: totComp ? Math.round(num(c.VL) / totComp * 10000) / 100 : 0,
        qt_itens_12m: num(s.QT_ITENS_12M), qt_itens_excl: num(s.QT_ITENS_EXCL),
        media_alt: s.MEDIA_ALT != null ? Math.round(num(s.MEDIA_ALT) * 10) / 10 : null,
        juros_12m: num(s.VL_JUROS_12M), desc_12m: num(s.VL_DESC_12M), prazo_neg: s.PRAZO_NEG_MEDIO != null ? Math.round(num(s.PRAZO_NEG_MEDIO)) : null,
        status_cgc: s.CH_STATUS_CGC || null, dt_ult_atu_cad: s.DT_ULT_ATU_CAD || null, pct_nr: Math.round(num(s.PCT_NR) * 1000) / 10,
        dt_calculo: s.DT_CALCULO || null
      };
    }).sort((a, b) => (b.score || 0) - (a.score || 0));
    const terc = fornecedores.filter(x => (f.grupo || !x.grupo) && x.saldo_total > 0);
    const porClasse = {};
    for (const x of terc) { const c = x.classe || '?'; porClasse[c] = porClasse[c] || { qt: 0, vl_vencido: 0, vl_total: 0 }; porClasse[c].qt++; porClasse[c].vl_vencido += x.saldo_vencido; porClasse[c].vl_total += x.saldo_total; }
    const vlT = terc.reduce((x, y) => x + y.saldo_total, 0), vlV = terc.reduce((x, y) => x + y.saldo_vencido, 0);
    const ab2 = terc.filter(x => x.classe === 'A' || x.classe === 'B'), abV = ab2.reduce((x, y) => x + y.saldo_vencido, 0);
    const resumoC = [
      `${descreveFiltro(f)}: ${terc.length} fornecedores com saldo reconhecido em aberto, ${fmtR(vlT)}, dos quais ${fmtR(vlV)} vencidos. O score vai de 0 a 1000 e mede atenção (dependência, exposição, atraso da Quality, condições e cadastro), não risco de calote.`,
      `${ab2.length} fornecedores estão nas classes A e B e concentram ${fmtR(abV)} do vencido. ${terc.filter(x => x.qt_itens_excl > 0).length} vendem pelo menos um item sem fornecedor alternativo nos últimos 24 meses.`,
      `Compras e pagamentos ${f.de || f.ate ? 'do período escolhido' : 'dos últimos 12 meses'}. Clique no título de qualquer coluna para ordenar; clique na linha para abrir a ficha. Os filtros e o Excel respeitam a lista exibida.`
    ];
    return {
      total: fornecedores.length, filtro: f, resumo: resumoC,
      kpi: { qt_fornecedores: terc.length, vl_total: vlT, vl_vencido: vlV,
             score_medio: terc.length ? Math.round(terc.reduce((s, x) => s + (x.score || 0), 0) / terc.length) : 0, por_classe: porClasse },
      fornecedores
    };
  });

  // Ficha do fornecedor ----------------------------------------------------
  app.get('/pagamentos/fornecedor/:agn', guard, async (req) => {
    const agn = parseInt(req.params.agn, 10);
    if (!agn) { const e = new Error('agn invalido'); e.statusCode = 400; throw e; }
    const [scoreR, cartR, serieR, titR, pagR, pagMesR, adtR, pedR, itensR] = await Promise.all([
      megaQuery(`
        SELECT SC.*, ${NOME} AS FORN, G.AGN_ST_FANTASIA, G.AGN_ST_CGC, G.AGN_CH_TIPOPESSOAFJ, G.UF_ST_SIGLA, G.AGN_CH_STATUSCGC,
               G.AGN_CH_STATUSINSCRESTADUAL, TO_CHAR(G.AGN_DT_ULTIMAATUCAD,'YYYY-MM-DD') AS DT_ATU_CAD,
               TO_CHAR(SC.DT_CALCULO,'YYYY-MM-DD HH24:MI') AS DT_CALC, TO_CHAR(SC.DT_ULT_ATU_CAD,'YYYY-MM-DD') AS DT_ULT_ATU
          FROM MEGA.CCS_TB_GFIN_FORN_SCORE SC, MEGA.GLO_AGENTES G
         WHERE SC.AGN_IN_CODIGO = ${agn} AND G.AGN_IN_CODIGO (+) = SC.AGN_IN_CODIGO`),
      // carteira AO VIVO (mesma regra da fotografia)
      megaQuery(`
        SELECT SUM(CASE WHEN REC='S' THEN S ELSE 0 END) AS SALDO_TOTAL,
               SUM(CASE WHEN REC='S' AND DV <  TRUNC(SYSDATE) THEN S ELSE 0 END) AS SALDO_VENCIDO,
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE) THEN S ELSE 0 END) AS SALDO_AVENCER,
               SUM(CASE WHEN REC='S' THEN 1 ELSE 0 END) AS QT_TIT, SUM(CASE WHEN REC='S' AND DV < TRUNC(SYSDATE) THEN 1 ELSE 0 END) AS QT_VENC,
               NVL(MAX(CASE WHEN REC='S' AND DV < TRUNC(SYSDATE) THEN TRUNC(SYSDATE) - DV END),0) AS MAIOR_ATRASO,
               SUM(CASE WHEN REC='S' AND DV < TRUNC(SYSDATE) AND TRUNC(SYSDATE)-DV <= 30 THEN S ELSE 0 END) AS D1_30,
               SUM(CASE WHEN REC='S' AND TRUNC(SYSDATE)-DV BETWEEN 31 AND 60 THEN S ELSE 0 END) AS D31_60,
               SUM(CASE WHEN REC='S' AND TRUNC(SYSDATE)-DV BETWEEN 61 AND 90 THEN S ELSE 0 END) AS D61_90,
               SUM(CASE WHEN REC='S' AND TRUNC(SYSDATE)-DV BETWEEN 91 AND 180 THEN S ELSE 0 END) AS D91_180,
               SUM(CASE WHEN REC='S' AND TRUNC(SYSDATE)-DV > 180 THEN S ELSE 0 END) AS D180P,
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE) AND DV < TRUNC(SYSDATE)+30 THEN S ELSE 0 END) AS AV30,
               -- [11/12/2026] faixas A VENCER (devolutiva: "aging nao bate com a tendencia" - o aging so mostrava vencido)
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE)+30 AND DV < TRUNC(SYSDATE)+60 THEN S ELSE 0 END) AS AV31_60,
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE)+60 AND DV < TRUNC(SYSDATE)+90 THEN S ELSE 0 END) AS AV61_90,
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE)+90 THEN S ELSE 0 END) AS AV90P,
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE) THEN 1 ELSE 0 END) AS QT_AV,
               SUM(CASE WHEN REC='N' THEN S ELSE 0 END) AS SALDO_NR, SUM(CASE WHEN REC='N' THEN 1 ELSE 0 END) AS QT_NR
          FROM (SELECT NVL(C.MOV_BO_TITRECONHECIDO,'N') REC, MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) DV, C.SALDO_EM_ABERTO S
                  FROM MEGA.FIN_VW_CONTASPAGAR C WHERE C.AGN_IN_CODIGO = ${agn} AND C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC')`),
      megaQuery(`
        SELECT TO_CHAR(SNAP_DT,'YYYY-MM-DD') AS DT, SALDO_TOTAL, SALDO_VENCIDO, SCORE
          FROM MEGA.CCS_TB_GFIN_FORN_SNAP WHERE AGN_IN_CODIGO = ${agn} AND SNAP_DT >= TRUNC(SYSDATE) - 90 ORDER BY SNAP_DT`),
      megaQuery(`
        SELECT C.MOV_IN_NUMLANCTO AS LANCTO, C.MOV_ST_DOCUMENTO AS DOC, C.MOV_ST_PARCELA AS PARC, C.TPD_ST_CODIGO AS TPD, C.FIL_IN_CODIGO AS FIL,
               TO_CHAR(C.MOV_DT_VENCTO,'YYYY-MM-DD') AS VENCTO, TO_CHAR(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO),'YYYY-MM-DD') AS PRORROGADO,
               C.MOV_RE_VALOR AS VALOR, C.SALDO_EM_ABERTO AS SALDO,
               TRUNC(SYSDATE) - MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) AS DIAS,
               NVL(C.MOV_BO_TITRECONHECIDO,'N') AS REC, SUBSTR(NVL(C.MOV_ST_COMPLHIST,''),1,60) AS HIST, ${DOCF('C')} AS DOCF
          FROM MEGA.FIN_VW_CONTASPAGAR C
         WHERE C.AGN_IN_CODIGO = ${agn} AND C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC'
         ORDER BY NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)`),
      megaQuery(`
        SELECT * FROM (
          SELECT TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS DT, B.MOV_RE_VALOR AS VALOR, T.MOV_ST_DOCUMENTO AS DOC, T.MOV_ST_PARCELA AS PARC, T.MOV_IN_NUMLANCTO AS LANCTO,
                 TO_CHAR(NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO),'YYYY-MM-DD') AS VENCTO,
                 TRUNC(B.MOV_DT_DATADOCTO) - MEGA.CCS_F_GFIN_DIA_UTIL(NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO)) AS ATRASO,
                 SUBSTR(NVL(B.MOV_ST_COMPLHIST,''),1,50) AS HIST,
                 -- [11/12/2026] forma de pagamento e conta que pagou: mov. da conta ligado a baixa por BXFINCPA (ver Gestor_Financeiro_Analitico.md)
                 (SELECT MAX(SUBSTR(D.TPD_ST_DESCRICAO,1,40)) FROM MEGA.FIN_REFERENCIAFIN R2, MEGA.FIN_MOVIMENTO M, MEGA.FIN_TIPO_DOCUMENTO D
                   WHERE R2.ORG_IN_CODIGO = B.ORG_IN_CODIGO AND R2.MOV_SEQ_IN_CODIGO = B.MOV_SEQ_IN_CODIGO AND R2.MOV_IN_NUMLANCTO = B.MOV_IN_NUMLANCTO
                     AND R2.REF_ST_TIPO = 'BXFINCPA' AND M.MOV_SEQ_IN_CODIGO = R2.REF_MOV_SEQ_IN_CODIGO AND M.MOV_IN_NUMLANCTO = R2.REF_MOV_IN_NUMLANCTO
                     AND D.TPD_ST_CODIGO (+) = M.TPD_ST_CODIGO) AS FORMA,
                 (SELECT MAX(SUBSTR(NVL(A.AGN_ST_FANTASIA, A.AGN_ST_NOME),1,40)) FROM MEGA.FIN_REFERENCIAFIN R2, MEGA.FIN_MOVIMENTO M, MEGA.GLO_AGENTES A
                   WHERE R2.ORG_IN_CODIGO = B.ORG_IN_CODIGO AND R2.MOV_SEQ_IN_CODIGO = B.MOV_SEQ_IN_CODIGO AND R2.MOV_IN_NUMLANCTO = B.MOV_IN_NUMLANCTO
                     AND R2.REF_ST_TIPO = 'BXFINCPA' AND M.MOV_SEQ_IN_CODIGO = R2.REF_MOV_SEQ_IN_CODIGO AND M.MOV_IN_NUMLANCTO = R2.REF_MOV_IN_NUMLANCTO
                     AND A.AGN_IN_CODIGO (+) = M.AGN_IN_CODIGO) AS CONTA
            FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
           WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
             AND T.AGN_IN_CODIGO = ${agn} AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(TRUNC(SYSDATE), -12)
           ORDER BY B.MOV_DT_DATADOCTO DESC
        ) WHERE ROWNUM <= 25`),
      megaQuery(`
        SELECT TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM') AS MES, COUNT(*) AS QT, SUM(B.MOV_RE_VALOR) AS VL
          FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
         WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
           AND T.AGN_IN_CODIGO = ${agn} AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(TRUNC(SYSDATE,'MM'), -11)
         GROUP BY TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM') ORDER BY 1`),
      megaQuery(`
        SELECT COUNT(*) AS QT, NVL(SUM(SALDO),0) AS VL FROM MEGA.FIN_VW_ADIANTAMENTO
         WHERE AGN_IN_CODIGO = ${agn} AND AGN_TAU_ST_CODIGO = 'F' AND SALDO > 0`),
      // [04/12/2026] fase 2: ultimos pedidos de compra (12 m)
      megaQuery(`
        SELECT * FROM (
          SELECT P.PDC_IN_CODIGO AS PED, P.FIL_IN_CODIGO AS FIL, TO_CHAR(P.PDC_DT_EMISSAO,'YYYY-MM-DD') AS DT, P.PDC_ST_SITUACAO AS SIT,
                 P.PDC_RE_TOTALPEDIDO AS VL, (SELECT COUNT(*) FROM MEGA.EST_ITENSPEDCOMPRA I WHERE I.PDC_IN_CODIGO = P.PDC_IN_CODIGO AND I.ORG_IN_CODIGO = P.ORG_IN_CODIGO) AS ITENS
            FROM MEGA.EST_PEDCOMPRAS P
           WHERE P.AGN_IN_CODIGO = ${agn} AND P.PDC_DT_EMISSAO >= ADD_MONTHS(TRUNC(SYSDATE), -12)
           ORDER BY P.PDC_DT_EMISSAO DESC, P.PDC_IN_CODIGO DESC
        ) WHERE ROWNUM <= 12`),
      // principais itens comprados (12 m) com fornecedores alternativos (24 m)
      megaQuery(`
        SELECT * FROM (
          SELECT I.PRO_IN_CODIGO AS PRO, SUBSTR(NVL(PR.PRO_ST_DESCRICAO, ''), 1, 60) AS DESCR, SUM(I.ITP_RE_VLTOTAL) AS VL,
                 SUM(I.ITP_RE_QUANTIDADE) AS QTD, COUNT(DISTINCT P.PDC_IN_CODIGO) AS PED, NVL(MAX(ALT.N_FORN), 1) - 1 AS ALTERNATIVOS,
                 -- [11/12/2026 macmini] preco unitario do pedido (sem IPI/ICMS-ST): medio ponderado pela qtd e o do pedido mais recente
                 MAX(I.UNI_ST_UNIDADE) AS UN,
                 ROUND(SUM(I.ITP_RE_VLUNITARIO * I.ITP_RE_QUANTIDADE) / NULLIF(SUM(I.ITP_RE_QUANTIDADE), 0), 4) AS PRECO_MEDIO,
                 ROUND(MAX(I.ITP_RE_VLUNITARIO) KEEP (DENSE_RANK LAST ORDER BY P.PDC_DT_EMISSAO, P.PDC_IN_CODIGO, I.ITP_IN_SEQUENCIA), 4) AS ULT_PRECO,
                 TO_CHAR(MAX(P.PDC_DT_EMISSAO),'YYYY-MM-DD') AS ULT_DT
            FROM MEGA.EST_PEDCOMPRAS P, MEGA.EST_ITENSPEDCOMPRA I, MEGA.EST_PRODUTOS PR,
                 (SELECT I2.PRO_IN_CODIGO, COUNT(DISTINCT P2.AGN_IN_CODIGO) AS N_FORN
                    FROM MEGA.EST_PEDCOMPRAS P2, MEGA.EST_ITENSPEDCOMPRA I2
                   WHERE I2.PDC_IN_CODIGO = P2.PDC_IN_CODIGO AND I2.ORG_IN_CODIGO = P2.ORG_IN_CODIGO
                     AND P2.PDC_DT_EMISSAO >= ADD_MONTHS(TRUNC(SYSDATE), -24) AND P2.PDC_ST_SITUACAO NOT IN ('PC','PR')
                   GROUP BY I2.PRO_IN_CODIGO) ALT
           WHERE I.PDC_IN_CODIGO = P.PDC_IN_CODIGO AND I.ORG_IN_CODIGO = P.ORG_IN_CODIGO
             AND PR.PRO_IN_CODIGO (+) = I.PRO_IN_CODIGO AND PR.PRO_TAB_IN_CODIGO (+) = I.PRO_TAB_IN_CODIGO AND PR.PRO_PAD_IN_CODIGO (+) = I.PRO_PAD_IN_CODIGO
             AND ALT.PRO_IN_CODIGO (+) = I.PRO_IN_CODIGO
             AND P.AGN_IN_CODIGO = ${agn} AND P.PDC_DT_EMISSAO >= ADD_MONTHS(TRUNC(SYSDATE), -12) AND P.PDC_ST_SITUACAO NOT IN ('PC','PR')
           GROUP BY I.PRO_IN_CODIGO, SUBSTR(NVL(PR.PRO_ST_DESCRICAO, ''), 1, 60)
           ORDER BY VL DESC
        ) WHERE ROWNUM <= 10`)
    ]);
    if (!scoreR.length) { const e = new Error('fornecedor sem score'); e.statusCode = 404; throw e; }
    const s = scoreR[0], c = cartR[0] || {}, ad = adtR[0] || {};
    const resumoF = [];
    { const nome = s.FORN || `Fornecedor ${agn}`;
      resumoF.push(`${nome} está na classe ${s.CLASSE || '—'} com score ${s.SCORE ?? '—'}. Saldo real em aberto de ${fmtR(num(c.SALDO_TOTAL))} em ${num(c.QT_TIT)} títulos, ${fmtR(num(c.SALDO_VENCIDO))} vencidos${num(c.MAIOR_ATRASO) > 0 ? ` (maior atraso ${num(c.MAIOR_ATRASO)} dias)` : ''}, ${fmtR(num(c.AV30))} vencendo em 30 dias.`);
      if (num(s.VL_COMPRAS_12M) > 0) resumoF.push(`Nos últimos 12 meses a Quality comprou ${fmtR(num(s.VL_COMPRAS_12M))} deste fornecedor (${Math.round(num(s.SHARE_COMPRAS) * 1000) / 10}% das compras) em ${num(s.QT_PED_12M)} pedidos; ${num(s.QT_ITENS_EXCL)} dos ${num(s.QT_ITENS_12M)} itens não têm fornecedor alternativo.`);
      else resumoF.push('Sem pedidos de compra nos últimos 12 meses; a dependência foi estimada pela participação nos pagamentos.');
      if (num(s.QT_PAG_12M) > 0) resumoF.push(`A Quality pagou ${fmtR(num(s.VL_PAGO_12M))} em ${num(s.QT_PAG_12M)} títulos, ${Math.round(num(s.PCT_PRAZO_12M) * 1000) / 10}% até o vencimento, atraso médio de ${Math.round(num(s.ATRASO_MEDIO_12M) * 10) / 10} dias; juros/multa ${fmtR(num(s.VL_JUROS_12M))} e descontos obtidos ${fmtR(num(s.VL_DESC_12M))}.`);
      const sinais = [];
      if ((s.AGN_CH_STATUSCGC || '') !== 'C') sinais.push('CNPJ não validado no cadastro');
      if (num(c.SALDO_NR) > 0) sinais.push(`${fmtR(num(c.SALDO_NR))} em títulos não reconhecidos`);
      if (num(ad.VL) > 0) sinais.push(`${fmtR(num(ad.VL))} de crédito/adiantamento disponível para abater`);
      if (!s.DT_ATU_CAD) sinais.push('cadastro nunca atualizado');
      resumoF.push(sinais.length ? `Atenção: ${sinais.join('; ')}.` : 'Sem sinais cadastrais ou de crédito a destacar.'); }
    return {
      agn_id: agn, fornecedor: s.FORN || `Fornecedor ${agn}`, fantasia: s.AGN_ST_FANTASIA || '',
      resumo: resumoF,
      grupo: false,
      score: s.SCORE != null ? num(s.SCORE) : null, classe: s.CLASSE || null, dt_calculo: s.DT_CALC || null,
      componentes: { dependencia: num(s.C_DEPENDENCIA), exposicao: num(s.C_EXPOSICAO), comportamento: num(s.C_COMPORTAMENTO),
                     condicoes: num(s.C_CONDICOES), cadastro: num(s.C_CADASTRO) },
      pagamentos: {
        vl_12m: num(s.VL_PAGO_12M), qt_12m: num(s.QT_PAG_12M),
        atraso_medio: Math.round(num(s.ATRASO_MEDIO_12M) * 10) / 10,
        pct_prazo: Math.round(num(s.PCT_PRAZO_12M) * 1000) / 10,
        share: Math.round(num(s.SHARE_12M) * 10000) / 100,
        por_mes: pagMesR.map(r => ({ mes: r.MES, qt: num(r.QT), vl: num(r.VL) })),
        ultimos: pagR.map(r => ({ lancto: num(r.LANCTO), data: r.DT, valor: num(r.VALOR), documento: r.DOC, parcela: r.PARC, vencto: r.VENCTO, atraso: num(r.ATRASO), hist: r.HIST || '', forma: r.FORMA || '', conta: r.CONTA || '' }))
      },
      carteira: {
        saldo_total: num(c.SALDO_TOTAL), saldo_vencido: num(c.SALDO_VENCIDO), saldo_avencer: num(c.SALDO_AVENCER),
        qt_tit: num(c.QT_TIT), qt_vencidos: num(c.QT_VENC), maior_atraso: num(c.MAIOR_ATRASO), av30: num(c.AV30),
        aging: { d1_30: num(c.D1_30), d31_60: num(c.D31_60), d61_90: num(c.D61_90), d91_180: num(c.D91_180), d180p: num(c.D180P) },
        saldo_nr: num(c.SALDO_NR), qt_nr: num(c.QT_NR),
        qt_avencer: num(c.QT_AV),
        avencer: { d0_30: num(c.AV30), d31_60: num(c.AV31_60), d61_90: num(c.AV61_90), d90p: num(c.AV90P) }
      },
      creditos: { qt: num(ad.QT), vl: num(ad.VL) },
      // [04/12/2026] fase 2
      cadastro: {
        cnpj: s.AGN_ST_CGC || '', tipo_pessoa: s.AGN_CH_TIPOPESSOAFJ || '', uf: s.UF_ST_SIGLA || '',
        status_cgc: s.AGN_CH_STATUSCGC || '', status_ie: s.AGN_CH_STATUSINSCRESTADUAL || '',
        ult_atualizacao: s.DT_ATU_CAD || null, pct_nr: Math.round(num(s.PCT_NR) * 1000) / 10
      },
      compras: {
        vl_12m: num(s.VL_COMPRAS_12M), qt_ped_12m: num(s.QT_PED_12M), qt_itens_12m: num(s.QT_ITENS_12M), qt_itens_excl: num(s.QT_ITENS_EXCL),
        media_alt: s.MEDIA_ALT != null ? Math.round(num(s.MEDIA_ALT) * 10) / 10 : null, share: Math.round(num(s.SHARE_COMPRAS) * 10000) / 100,
        pedidos: pedR.map(r => ({ pedido: num(r.PED), fil_id: num(r.FIL), data: r.DT, situacao: r.SIT, vl: num(r.VL), itens: num(r.ITENS) })),
        itens: itensR.map(r => ({ produto: num(r.PRO), descricao: r.DESCR || '', vl: num(r.VL), qtd: num(r.QTD), pedidos: num(r.PED), alternativos: num(r.ALTERNATIVOS),
                                un: r.UN || '', preco_medio: num(r.PRECO_MEDIO), ult_preco: num(r.ULT_PRECO), ult_data: r.ULT_DT || null }))
      },
      condicoes: {
        juros_12m: num(s.VL_JUROS_12M), desc_12m: num(s.VL_DESC_12M), prazo_neg: s.PRAZO_NEG_MEDIO != null ? Math.round(num(s.PRAZO_NEG_MEDIO)) : null,
        pct_juros: num(s.VL_PAGO_12M) > 0 ? Math.round(num(s.VL_JUROS_12M) / num(s.VL_PAGO_12M) * 10000) / 100 : 0,
        pct_desc: num(s.VL_PAGO_12M) > 0 ? Math.round(num(s.VL_DESC_12M) / num(s.VL_PAGO_12M) * 10000) / 100 : 0
      },
      tendencia: serieR.map(r => ({ data: r.DT, saldo_total: num(r.SALDO_TOTAL), saldo_vencido: num(r.SALDO_VENCIDO), score: r.SCORE != null ? num(r.SCORE) : null })),
      titulos: titR.map(r => ({
        lancto: num(r.LANCTO), documento: r.DOC, parcela: r.PARC, tipo: r.TPD, fil_id: num(r.FIL), vencto: r.VENCTO, prorrogado: r.PRORROGADO,
        valor: num(r.VALOR), saldo: num(r.SALDO), dias_atraso: num(r.DIAS), reconhecido: r.REC === 'S', hist: r.HIST || '', doc_fiscal: r.DOCF || 'PRO'
      }))
    };
  });

  // [11/12/2026 macmini] Fornecedores de um item (24 m) com o ULTIMO pedido de cada um - modal "Alternativos" da Ficha.
  // Mesma regra do numero de alternativos da Ficha: pedidos dos ultimos 24 meses, sem cancelados (PC) nem reprovados (PR).
  // ?agn= marca o fornecedor da Ficha (atual) para a comparacao de preco.
  app.get('/pagamentos/item/:pro/fornecedores', guard, async (req) => {
    const pro = qsafeN(req.params.pro), agn = qsafeN(req.query.agn);
    if (!pro) { const e = new Error('produto invalido'); e.statusCode = 400; throw e; }
    const [prodR, fornR] = await Promise.all([
      megaQuery(`SELECT MAX(PRO_ST_DESCRICAO) AS DESCR FROM MEGA.EST_PRODUTOS WHERE PRO_IN_CODIGO = ${pro}`),
      megaQuery(`
        WITH L AS (
          SELECT P.AGN_IN_CODIGO AGN, P.ORG_IN_CODIGO ORG, P.PDC_IN_CODIGO PDC, P.FIL_IN_CODIGO FIL, P.PDC_DT_EMISSAO DT, P.PDC_ST_SITUACAO SIT,
                 P.COND_ST_CODIGO COND, P.COND_TAB_IN_CODIGO COND_TAB, P.PDC_ST_CONTATO CONTATO, P.TRAN_IN_CODIGO TRAN,
                 P.PDC_RE_VLMERCADORIA P_MERC, P.PDC_RE_TOTALDESCONTOS P_DESC, P.PDC_RE_TOTALFRETE P_FRETE, P.PDC_RE_TOTALPEDIDO P_TOTAL,
                 P.PDC_DT_VALIDADEINICIO VAL_INI, P.PDC_DT_VALIDADEFIM VAL_FIM,
                 I.ITP_RE_QUANTIDADE QTD, I.UNI_ST_UNIDADE UN, I.ITP_RE_VLUNITARIO VLUNIT, I.ITP_RE_VLDESC VLDESC,
                 I.ITP_RE_PERCIPI PIPI, I.ITP_RE_VLIPI VLIPI, I.ITP_RE_PERCICM PICM, I.ITP_RE_VLICMS VLICM, I.ITP_RE_VLICMRETIDO VLST,
                 I.ITP_RE_VLFRETE VLFRETE, I.ITP_RE_VLTOTAL VLTOT, I.ITP_ST_MARCA MARCA, I.ITP_ST_REFERENCIA REF,
                 ROW_NUMBER() OVER (PARTITION BY P.AGN_IN_CODIGO ORDER BY P.PDC_DT_EMISSAO DESC, P.PDC_IN_CODIGO DESC, I.ITP_IN_SEQUENCIA DESC) RN,
                 COUNT(DISTINCT P.PDC_IN_CODIGO) OVER (PARTITION BY P.AGN_IN_CODIGO) N_PED,
                 SUM(I.ITP_RE_QUANTIDADE) OVER (PARTITION BY P.AGN_IN_CODIGO) S_QTD,
                 SUM(I.ITP_RE_VLTOTAL) OVER (PARTITION BY P.AGN_IN_CODIGO) S_VL,
                 SUM(I.ITP_RE_VLUNITARIO * I.ITP_RE_QUANTIDADE) OVER (PARTITION BY P.AGN_IN_CODIGO) S_VU,
                 MIN(I.ITP_RE_VLUNITARIO) OVER (PARTITION BY P.AGN_IN_CODIGO) MIN_VU, MAX(I.ITP_RE_VLUNITARIO) OVER (PARTITION BY P.AGN_IN_CODIGO) MAX_VU,
                 MIN(P.PDC_DT_EMISSAO) OVER (PARTITION BY P.AGN_IN_CODIGO) PRIM_DT
            FROM MEGA.EST_PEDCOMPRAS P, MEGA.EST_ITENSPEDCOMPRA I
           WHERE I.PDC_IN_CODIGO = P.PDC_IN_CODIGO AND I.ORG_IN_CODIGO = P.ORG_IN_CODIGO AND I.PRO_IN_CODIGO = ${pro}
             AND P.PDC_DT_EMISSAO >= ADD_MONTHS(TRUNC(SYSDATE), -24) AND P.PDC_ST_SITUACAO NOT IN ('PC','PR'))
        SELECT L.AGN, ${NOME} AS NOME, G.AGN_ST_FANTASIA AS FANT, G.AGN_ST_CGC AS CNPJ, G.UF_ST_SIGLA AS UF, G.AGN_ST_MUNICIPIO AS MUN,
               G.AGN_ST_EMAIL AS EMAIL, G.AGN_CH_STATUSCGC AS STCGC,
               L.N_PED, ROUND(L.S_QTD, 4) AS S_QTD, ROUND(L.S_VL, 2) AS S_VL, ROUND(L.S_VU / NULLIF(L.S_QTD, 0), 4) AS PRECO_MEDIO,
               ROUND(L.MIN_VU, 4) AS MIN_VU, ROUND(L.MAX_VU, 4) AS MAX_VU, TO_CHAR(L.PRIM_DT,'YYYY-MM-DD') AS PRIM_DT,
               L.ORG, L.PDC, L.FIL, TO_CHAR(L.DT,'YYYY-MM-DD') AS DT, L.SIT, L.COND, C.COND_ST_NOME AS COND_NOME, C.COND_IN_PARCELAS AS COND_PARC,
               L.CONTATO, NVL(T.AGN_ST_FANTASIA, T.AGN_ST_NOME) AS TRANSP,
               TO_CHAR(L.VAL_INI,'YYYY-MM-DD') AS VAL_INI, TO_CHAR(L.VAL_FIM,'YYYY-MM-DD') AS VAL_FIM,
               ROUND(L.P_MERC, 2) AS P_MERC, ROUND(L.P_DESC, 2) AS P_DESC, ROUND(L.P_FRETE, 2) AS P_FRETE, ROUND(L.P_TOTAL, 2) AS P_TOTAL,
               (SELECT COUNT(*) FROM MEGA.EST_ITENSPEDCOMPRA X WHERE X.PDC_IN_CODIGO = L.PDC AND X.ORG_IN_CODIGO = L.ORG) AS P_ITENS,
               ROUND(L.QTD, 4) AS QTD, L.UN, ROUND(L.VLUNIT, 4) AS VLUNIT, ROUND(L.VLDESC, 2) AS VLDESC,
               L.PIPI, ROUND(L.VLIPI, 2) AS VLIPI, L.PICM, ROUND(L.VLICM, 2) AS VLICM, ROUND(L.VLST, 2) AS VLST,
               ROUND(L.VLFRETE, 2) AS VLFRETE, ROUND(L.VLTOT, 2) AS VLTOT, L.MARCA, L.REF
          FROM L, MEGA.GLO_AGENTES G, MEGA.GLO_CONDPAGTO C, MEGA.GLO_AGENTES T
         WHERE L.RN = 1 AND G.AGN_IN_CODIGO (+) = L.AGN
           AND C.COND_ST_CODIGO (+) = L.COND AND C.COND_TAB_IN_CODIGO (+) = L.COND_TAB
           AND T.AGN_IN_CODIGO (+) = L.TRAN
         ORDER BY L.S_VL DESC`)
    ]);
    const forn = fornR.map(r => ({
      agn_id: num(r.AGN), nome: r.NOME || `Fornecedor ${r.AGN}`, fantasia: r.FANT || '', cnpj: r.CNPJ || '', uf: r.UF || '', municipio: r.MUN || '',
      email: r.EMAIL || '', cnpj_ok: r.STCGC === 'C', atual: agn != null && num(r.AGN) === agn,
      pedidos: num(r.N_PED), qtd: num(r.S_QTD), valor: num(r.S_VL), preco_medio: num(r.PRECO_MEDIO), preco_min: num(r.MIN_VU), preco_max: num(r.MAX_VU),
      primeira_compra: r.PRIM_DT || null,
      ultimo: {
        org: num(r.ORG), pedido: num(r.PDC), fil_id: num(r.FIL), data: r.DT, situacao: r.SIT || '',
        cond: r.COND || '', cond_nome: r.COND_NOME || '', cond_parcelas: r.COND_PARC != null ? num(r.COND_PARC) : null,
        contato: r.CONTATO || '', transportadora: r.TRANSP || '', validade_ini: r.VAL_INI || null, validade_fim: r.VAL_FIM || null,
        pedido_mercadoria: num(r.P_MERC), pedido_descontos: num(r.P_DESC), pedido_frete: num(r.P_FRETE), pedido_total: num(r.P_TOTAL), pedido_itens: num(r.P_ITENS),
        qtd: num(r.QTD), un: r.UN || '', preco: num(r.VLUNIT), desconto: num(r.VLDESC), perc_ipi: num(r.PIPI), ipi: num(r.VLIPI),
        perc_icms: num(r.PICM), icms: num(r.VLICM), icms_st: num(r.VLST), frete: num(r.VLFRETE), total_item: num(r.VLTOT),
        marca: r.MARCA || '', referencia: r.REF || ''
      }
    }));
    const atual = forn.find(f => f.atual);
    return { produto: pro, descricao: prodR[0]?.DESCR || `produto ${pro}`, agn_atual: agn, preco_atual: atual ? atual.ultimo.preco : null, fornecedores: forn };
  });

  // [04/12/2026] Modal analitico: os titulos (ou fornecedores/pagamentos) por tras de cada numero do painel.
  // tipo = fatia; chave = complemento (filial, semana, classe, mes). Dominio fechado: nada do request entra no SQL sem validacao.
  app.get('/pagamentos/analitico', guard, async (req) => {
    const tipo = String(req.query?.tipo || ''); const chave = String(req.query?.chave || '');
    // [11/12/2026 macmini] mesmos filtros do Painel/Carteira (vis, fil, grupo, de/ate/base): o numero clicado e a lista batem
    const f = filtro(req.query);
    const DV = DVx('C');
    const BASE = `C.SALDO_EM_ABERTO > 0 AND ${wTit(f, 'C')}`;
    const BASEG = `C.SALDO_EM_ABERTO > 0 AND ${wTit({ ...f, grupo: true }, 'C')}`;
    const REAL = `${BASE} AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'S'`;
    const fat = {
      vencido:     { t: 'Vencido real',                 w: `${REAL} AND ${DV} < TRUNC(SYSDATE)` },
      semana:      { t: 'Compromisso da semana',        w: `${REAL} AND ${DV} < TRUNC(SYSDATE) + 7` },
      av7:         { t: 'A vencer em 7 dias',           w: `${REAL} AND ${DV} >= TRUNC(SYSDATE) AND ${DV} < TRUNC(SYSDATE) + 7` },
      av30:        { t: 'A vencer em 30 dias',          w: `${REAL} AND ${DV} >= TRUNC(SYSDATE) AND ${DV} < TRUNC(SYSDATE) + 30` },
      av60:        { t: 'A vencer de 31 a 60 dias',     w: `${REAL} AND ${DV} >= TRUNC(SYSDATE) + 30 AND ${DV} < TRUNC(SYSDATE) + 60` },
      av90:        { t: 'A vencer de 61 a 90 dias',     w: `${REAL} AND ${DV} >= TRUNC(SYSDATE) + 60 AND ${DV} < TRUNC(SYSDATE) + 90` },
      av90p:       { t: 'A vencer depois de 90 dias',   w: `${REAL} AND ${DV} >= TRUNC(SYSDATE) + 90` },
      avencer:     { t: 'Total a vencer',               w: `${REAL} AND ${DV} >= TRUNC(SYSDATE)` },
      desembolso30:{ t: 'Desembolso dos próximos 30 dias (vencido + a vencer)', w: `${REAL} AND ${DV} < TRUNC(SYSDATE) + 30` },
      desembolso7: { t: 'Desembolso dos próximos 7 dias (vencido + a vencer)',  w: `${REAL} AND ${DV} < TRUNC(SYSDATE) + 7` },
      d1_30:       { t: 'Vencido de 1 a 30 dias',       w: `${REAL} AND ${DV} < TRUNC(SYSDATE) AND TRUNC(SYSDATE) - ${DV} <= 30` },
      d31_60:      { t: 'Vencido de 31 a 60 dias',      w: `${REAL} AND TRUNC(SYSDATE) - ${DV} BETWEEN 31 AND 60` },
      d61_90:      { t: 'Vencido de 61 a 90 dias',      w: `${REAL} AND TRUNC(SYSDATE) - ${DV} BETWEEN 61 AND 90` },
      d91_180:     { t: 'Vencido de 91 a 180 dias',     w: `${REAL} AND TRUNC(SYSDATE) - ${DV} BETWEEN 91 AND 180` },
      d180p:       { t: 'Vencido há mais de 180 dias',  w: `${REAL} AND TRUNC(SYSDATE) - ${DV} > 180` },
      d90p:        { t: 'Vencido há mais de 90 dias',   w: `${REAL} AND TRUNC(SYSDATE) - ${DV} > 90` },
      prorrogados: { t: 'Títulos prorrogados em aberto', w: `${REAL} AND C.MOV_DT_PRORROGADO IS NOT NULL AND TRUNC(C.MOV_DT_PRORROGADO) <> TRUNC(C.MOV_DT_VENCTO)` },
      nr:          { t: 'Títulos não reconhecidos', w: `${BASE} AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'N'` },
      grupo:       { t: 'Títulos de empresas do grupo',  w: `${BASEG} AND C.AGN_IN_CODIGO IN ${GRUPO}` },
      real:        { t: 'Contas a pagar real em aberto', w: REAL },
      fiscal:      { t: 'Fiscal: títulos com nota de entrada no Mega', w: `${REAL} AND ${DOCF('C')} IS NOT NULL` },
      pro:         { t: 'PRO: títulos sem nota (recibo, despesa, adiantamento)', w: `${REAL} AND ${DOCF('C')} IS NULL` },
      fisco:       { t: 'Impostos, guias e encargos (fora da visão de fornecedores)', w: `C.SALDO_EM_ABERTO > 0 AND ${wTit({ ...f, fisco: true }, 'C')} AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'S' AND ${EH_FISCO('C')}` },
      fisco_venc:  { t: 'Impostos, guias e encargos vencidos', w: `C.SALDO_EM_ABERTO > 0 AND ${wTit({ ...f, fisco: true }, 'C')} AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'S' AND ${EH_FISCO('C')} AND ${DV} < TRUNC(SYSDATE)` },
      fiscal_venc: { t: 'Fiscal vencido', w: `${REAL} AND ${DOCF('C')} IS NOT NULL AND ${DV} < TRUNC(SYSDATE)` },
      pro_venc:    { t: 'PRO vencido', w: `${REAL} AND ${DOCF('C')} IS NULL AND ${DV} < TRUNC(SYSDATE)` },
      fornecedor:  { t: 'Títulos em aberto do fornecedor', w: `C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC' AND C.AGN_IN_CODIGO = ${qsafeN(chave) ?? -1}` }
    };
    let where = null, titulo = '';
    if (fat[tipo]) { where = fat[tipo].w; titulo = fat[tipo].t; }
    else if (tipo === 'filial') { const fl = qsafeN(chave); if (fl == null) throw Object.assign(new Error('filial invalida'), { statusCode: 400 }); where = `${REAL} AND C.FIL_IN_CODIGO = ${fl}`; titulo = `Contas a pagar real da filial ${fl}`; }
    else if (tipo === 'filial_vencido') { const fl = qsafeN(chave); if (fl == null) throw Object.assign(new Error('filial invalida'), { statusCode: 400 }); where = `${REAL} AND C.FIL_IN_CODIGO = ${fl} AND ${DV} < TRUNC(SYSDATE)`; titulo = `Vencido real da filial ${fl}`; }
    else if (tipo === 'filial_nr') { const fl = qsafeN(chave); if (fl == null) throw Object.assign(new Error('filial invalida'), { statusCode: 400 }); where = `${BASE} AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'N' AND C.FIL_IN_CODIGO = ${fl}`; titulo = `Não reconhecidos da filial ${fl}`; }
    else if (tipo === 'filiais' || tipo === 'filiais_vencido' || tipo === 'filiais_nr') {
      // [29/12/2026] linha "por empresa" da analise por filial: chave = lista de filiais da empresa (200,400)
      const ids = [...new Set(String(chave || '').split(',').map(qsafeN).filter(n => n != null))].slice(0, 60);
      if (!ids.length) throw Object.assign(new Error('filiais invalidas'), { statusCode: 400 });
      const IN = `C.FIL_IN_CODIGO IN (${ids.join(',')})`, rot = ids.length === 1 ? `da filial ${ids[0]}` : `das filiais ${ids.join(', ')}`;
      if (tipo === 'filiais') { where = `${REAL} AND ${IN}`; titulo = `Contas a pagar real ${rot}`; }
      else if (tipo === 'filiais_vencido') { where = `${REAL} AND ${IN} AND ${DV} < TRUNC(SYSDATE)`; titulo = `Vencido real ${rot}`; }
      else { where = `${BASE} AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'N' AND ${IN}`; titulo = `Não reconhecidos ${rot}`; }
    }
    else if (tipo === 'semana_n') { const n = qsafeN(chave); if (n == null || n < 1 || n > 8) throw Object.assign(new Error('semana invalida'), { statusCode: 400 }); where = `${REAL} AND ${DV} >= TRUNC(SYSDATE) + ${(n - 1) * 7} AND ${DV} < TRUNC(SYSDATE) + ${n * 7}`; titulo = `Desembolso previsto na semana ${n}`; }
    else if (tipo === 'mes') {
      if (!/^\d{4}-\d{2}$/.test(chave)) throw Object.assign(new Error('mes invalido'), { statusCode: 400 });
      const rows = await megaQuery(`
        SELECT * FROM (
          SELECT TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS DT, B.MOV_RE_VALOR AS VALOR, T.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, T.MOV_IN_NUMLANCTO AS LANCTO,
                 T.MOV_ST_DOCUMENTO AS DOC, T.MOV_ST_PARCELA AS PARC, T.FIL_IN_CODIGO AS FIL,
                 TO_CHAR(NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO),'YYYY-MM-DD') AS VENCTO,
                 TRUNC(B.MOV_DT_DATADOCTO) - MEGA.CCS_F_GFIN_DIA_UTIL(NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO)) AS ATRASO, SUBSTR(NVL(B.MOV_ST_COMPLHIST,''),1,50) AS HIST
            FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T, MEGA.GLO_AGENTES G
           WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
             AND G.AGN_IN_CODIGO (+) = T.AGN_IN_CODIGO
             AND TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM') = '${chave}' AND ${wTit(f, 'T', { periodo: false })} AND ${wPagPeriodo(f, 'B')}
           ORDER BY B.MOV_DT_DATADOCTO DESC, B.MOV_RE_VALOR DESC
        ) WHERE ROWNUM <= 3000`);
      return { titulo: `Pagamentos realizados em ${chave.split('-').reverse().join('/')}`, tipo: 'pagamentos', total: rows.reduce((x, r) => x + num(r.VALOR), 0), qt: rows.length,
        linhas: rows.map(r => ({ lancto: num(r.LANCTO), data: r.DT, valor: num(r.VALOR), agn_id: num(r.AGN), fornecedor: r.FORN || `Fornecedor ${r.AGN}`, documento: r.DOC, parcela: r.PARC, fil_id: num(r.FIL), vencto: r.VENCTO, atraso: num(r.ATRASO), hist: r.HIST || '' })) };
    }
    else if (tipo === 'recebimento7' || tipo === 'recebimento30') {
      const dias = tipo === 'recebimento7' ? 7 : 30;
      const rows = await megaQuery(`
        SELECT * FROM (
          SELECT C.AGN_IN_CODIGO AS AGN, NVL(G.AGN_ST_NOME, G.AGN_ST_FANTASIA) AS CLI, C.MOV_ST_DOCUMENTO AS DOC, C.MOV_ST_PARCELA AS PARC, C.FIL_IN_CODIGO AS FIL,
                 TO_CHAR(C.MOV_DT_PRORROGADO,'YYYY-MM-DD') AS VENCTO, C.SALDO_EM_ABERTO AS SALDO, C.TPD_ST_CODIGO AS TPD
            FROM MEGA.FIN_VW_CONTASRECEBER C, MEGA.GLO_AGENTES G,
                 (SELECT AGN_IN_CODIGO, CH_INTERNO, CH_GRUPO_ISENTO FROM MEGA.CCS_TB_GFIN_CARTEIRA_SNAP
                   WHERE SNAP_DT = (SELECT MAX(SNAP_DT) FROM MEGA.CCS_TB_GFIN_CARTEIRA_SNAP)) X
           WHERE X.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO AND G.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO
             AND C.SALDO_EM_ABERTO > 0 AND C.TPD_ST_CODIGO NOT IN ('PDV')
             AND NVL(X.CH_INTERNO,'N') = 'N' AND NVL(X.CH_GRUPO_ISENTO,'N') = 'N'
             AND C.MOV_DT_PRORROGADO >= TRUNC(SYSDATE) AND C.MOV_DT_PRORROGADO < TRUNC(SYSDATE) + ${dias}
           ORDER BY C.MOV_DT_PRORROGADO, C.SALDO_EM_ABERTO DESC
        ) WHERE ROWNUM <= 3000`);
      return { titulo: `Recebimento previsto em ${dias} dias (clientes externos)`, tipo: 'recebimento', total: rows.reduce((x, r) => x + num(r.SALDO), 0), qt: rows.length,
        linhas: rows.map(r => ({ agn_id: num(r.AGN), cliente: r.CLI || `Cliente ${r.AGN}`, documento: r.DOC, parcela: r.PARC, fil_id: num(r.FIL), vencto: r.VENCTO, saldo: num(r.SALDO), tipo: r.TPD })) };
    }
    else throw Object.assign(new Error('tipo invalido'), { statusCode: 400 });

    const rows = await megaQuery(`
      SELECT * FROM (
        SELECT C.MOV_IN_NUMLANCTO AS LANCTO, C.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, C.MOV_ST_DOCUMENTO AS DOC, C.MOV_ST_PARCELA AS PARC, C.TPD_ST_CODIGO AS TPD,
               C.FIL_IN_CODIGO AS FIL, TO_CHAR(C.MOV_DT_VENCTO,'YYYY-MM-DD') AS VENCTO, TO_CHAR(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO),'YYYY-MM-DD') AS PRORROGADO,
               C.MOV_RE_VALOR AS VALOR, C.SALDO_EM_ABERTO AS SALDO, TRUNC(SYSDATE) - ${DV} AS DIAS, NVL(C.MOV_BO_TITRECONHECIDO,'N') AS REC,
               SUBSTR(NVL(C.MOV_ST_COMPLHIST,''),1,50) AS HIST, SC.CLASSE, SC.SCORE,
               TO_CHAR(C.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS EMISSAO, ${DOCF('C')} AS DOCF
          FROM MEGA.FIN_VW_CONTASPAGAR C, MEGA.GLO_AGENTES G, MEGA.CCS_TB_GFIN_FORN_SCORE SC
         WHERE ${where}
           AND G.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO AND SC.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO
         ORDER BY C.SALDO_EM_ABERTO DESC
      ) WHERE ROWNUM <= 3000`);
    return { titulo, tipo: 'titulos', total: rows.reduce((x, r) => x + num(r.SALDO), 0), qt: rows.length,
      linhas: rows.map(r => ({ lancto: num(r.LANCTO), agn_id: num(r.AGN), fornecedor: r.FORN || `Fornecedor ${r.AGN}`, documento: r.DOC, parcela: r.PARC, tipo: r.TPD, fil_id: num(r.FIL),
        emissao: r.EMISSAO, vencto: r.VENCTO, prorrogado: r.PRORROGADO, valor: num(r.VALOR), saldo: num(r.SALDO), dias_atraso: num(r.DIAS), reconhecido: r.REC === 'S',
        doc_fiscal: r.DOCF || 'PRO', hist: r.HIST || '', classe: r.CLASSE || null, score: r.SCORE != null ? num(r.SCORE) : null })) };
  });

  // [11/12/2026 macmini] Abrir o titulo (devolutiva: "abrir o titulo - em aberto e ultimos pagamentos"): documento, parcelas,
  // nota fiscal de origem (chave), baixas com forma e conta, rateio por classe financeira / centro de custo / projeto.
  app.get('/pagamentos/titulo/:lancto', guard, async (req) => {
    const l = qsafeN(req.params.lancto);
    if (!l) throw Object.assign(new Error('lancamento invalido'), { statusCode: 400 });
    const [tR, rtR, bxR] = await Promise.all([
      megaQuery(`
        SELECT C.MOV_IN_NUMLANCTO AS LANCTO, C.ORG_IN_CODIGO AS ORG, C.FIL_IN_CODIGO AS FIL, C.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, G.AGN_ST_CGC AS CNPJ,
               C.MOV_ST_DOCUMENTO AS DOC, C.MOV_ST_PARCELA AS PARC, C.TPD_ST_CODIGO AS TPD, D.TPD_ST_DESCRICAO AS TPD_DESC,
               TO_CHAR(C.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS EMISSAO, TO_CHAR(C.MOV_DT_ENTRADA,'YYYY-MM-DD') AS ENTRADA,
               TO_CHAR(C.MOV_DT_VENCTO,'YYYY-MM-DD') AS VENCTO, TO_CHAR(C.MOV_DT_PRORROGADO,'YYYY-MM-DD') AS PRORROG,
               TO_CHAR(${DVx('C')},'YYYY-MM-DD') AS DIA_UTIL, C.MOV_RE_VALOR AS VALOR, C.SALDO_EM_ABERTO AS SALDO,
               NVL(C.MOV_BO_TITRECONHECIDO,'N') AS REC, C.MOV_BO_APROVADOADM AS APROV, C.MOV_ST_COMPLHIST AS HIST, C.CPA_ST_CODIGOBARRAS AS BARRAS,
               TO_CHAR(C.MOV_DT_DATAINC,'YYYY-MM-DD HH24:MI') AS INCL, C.FPA_IN_NUMERO AS FPA, C.FPA_TPD_ST_CODIGO AS FPA_TPD, C.SER_ST_CODIGO AS SER,
               C.SER_IN_SEQUENCIA AS SERSEQ, C.FPA_IN_CONTADOR AS CONT, ${DOCF('C')} AS DOCF,
               F.RCB_ST_NOTA AS NOTA, F.PDC_IN_CODIGO AS PEDIDO, TO_CHAR(F.FPA_DT_EMISSAO,'YYYY-MM-DD') AS FPA_EMISSAO, F.FPA_RE_VALOR AS FPA_VALOR, F.FPA_IN_NUMPARCELAS AS NPARC,
               (SELECT MAX(NVL(TRIM(R.RCB_ST_CHAVEACESSO), TRIM(R.RCB_ST_CHAVEACESSOCTE))) FROM MEGA.EST_RECEBIMENTO R
                 WHERE R.ORG_IN_CODIGO = F.ORG_IN_CODIGO AND R.AGN_IN_CODIGO = F.AGN_IN_CODIGO AND R.RCB_ST_NOTA = F.RCB_ST_NOTA) AS CHAVE
          FROM MEGA.FIN_VW_CONTASPAGAR C, MEGA.GLO_AGENTES G, MEGA.FIN_TIPO_DOCUMENTO D, MEGA.FIN_FATURAPAGAR F
         WHERE C.MOV_IN_NUMLANCTO = ${l} AND G.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO AND D.TPD_ST_CODIGO (+) = C.TPD_ST_CODIGO
           AND F.ORG_TAB_IN_CODIGO (+) = C.ORG_TAB_IN_CODIGO AND F.ORG_PAD_IN_CODIGO (+) = C.ORG_PAD_IN_CODIGO AND F.ORG_IN_CODIGO (+) = C.ORG_IN_CODIGO
           AND F.ORG_TAU_ST_CODIGO (+) = C.ORG_TAU_ST_CODIGO AND F.AGN_TAB_IN_CODIGO (+) = C.AGN_TAB_IN_CODIGO AND F.AGN_PAD_IN_CODIGO (+) = C.AGN_PAD_IN_CODIGO
           AND F.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO AND F.AGN_TAU_ST_CODIGO (+) = C.AGN_TAU_ST_CODIGO AND F.FPA_TPD_ST_CODIGO (+) = C.FPA_TPD_ST_CODIGO
           AND F.SER_TAB_IN_CODIGO (+) = C.SER_TAB_IN_CODIGO AND F.SER_ST_CODIGO (+) = C.SER_ST_CODIGO AND F.SER_IN_SEQUENCIA (+) = C.SER_IN_SEQUENCIA
           AND F.FPA_IN_NUMERO (+) = C.FPA_IN_NUMERO AND F.FPA_IN_CONTADOR (+) = C.FPA_IN_CONTADOR`),
      megaQuery(`
        SELECT R.CLA_ST_EXTENSO AS CLA_COD, R.CLA_ST_DESCRICAO AS CLA, R.CUS_ST_EXTENSO AS CUS_COD, R.CUS_ST_DESCRICAO AS CUS,
               R.PRO_ST_EXTENSO AS PRJ_COD, R.PRO_ST_DESCRICAO AS PRJ, R.PRO_RE_VALOR AS VL
          FROM MEGA.FIN_VW_RATEIOMOVTO R WHERE R.MOV_IN_NUMLANCTO = ${l} ORDER BY R.PRO_RE_VALOR DESC`),
      megaQuery(`
        SELECT B.MOV_IN_NUMLANCTO AS BX, TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS DT, B.MOV_RE_VALOR AS VALOR, B.TPD_ST_CODIGO AS TPD,
               SUBSTR(NVL(B.MOV_ST_COMPLHIST,''),1,120) AS HIST, TO_CHAR(B.MOV_DT_DATAINC,'YYYY-MM-DD HH24:MI') AS INCL,
               (SELECT MAX(SUBSTR(D.TPD_ST_DESCRICAO,1,40)) FROM MEGA.FIN_REFERENCIAFIN R2, MEGA.FIN_MOVIMENTO M, MEGA.FIN_TIPO_DOCUMENTO D
                 WHERE R2.ORG_IN_CODIGO = B.ORG_IN_CODIGO AND R2.MOV_SEQ_IN_CODIGO = B.MOV_SEQ_IN_CODIGO AND R2.MOV_IN_NUMLANCTO = B.MOV_IN_NUMLANCTO
                   AND R2.REF_ST_TIPO = 'BXFINCPA' AND M.MOV_SEQ_IN_CODIGO = R2.REF_MOV_SEQ_IN_CODIGO AND M.MOV_IN_NUMLANCTO = R2.REF_MOV_IN_NUMLANCTO
                   AND D.TPD_ST_CODIGO (+) = M.TPD_ST_CODIGO) AS FORMA,
               (SELECT MAX(SUBSTR(NVL(A.AGN_ST_FANTASIA, A.AGN_ST_NOME),1,50)) FROM MEGA.FIN_REFERENCIAFIN R2, MEGA.FIN_MOVIMENTO M, MEGA.GLO_AGENTES A
                 WHERE R2.ORG_IN_CODIGO = B.ORG_IN_CODIGO AND R2.MOV_SEQ_IN_CODIGO = B.MOV_SEQ_IN_CODIGO AND R2.MOV_IN_NUMLANCTO = B.MOV_IN_NUMLANCTO
                   AND R2.REF_ST_TIPO = 'BXFINCPA' AND M.MOV_SEQ_IN_CODIGO = R2.REF_MOV_SEQ_IN_CODIGO AND M.MOV_IN_NUMLANCTO = R2.REF_MOV_IN_NUMLANCTO
                   AND A.AGN_IN_CODIGO (+) = M.AGN_IN_CODIGO) AS CONTA
          FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B
         WHERE R.REF_ST_TIPO = 'BXCPA' AND R.REF_MOV_IN_NUMLANCTO = ${l} AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO
         ORDER BY B.MOV_DT_DATADOCTO, B.MOV_IN_NUMLANCTO`)
    ]);
    if (!tR.length) throw Object.assign(new Error('titulo nao encontrado'), { statusCode: 404 });
    const t = tR[0];
    const esc = v => String(v ?? '').replace(/'/g, "''");
    const parcR = t.FPA ? await megaQuery(`
        SELECT C.MOV_IN_NUMLANCTO AS LANCTO, C.MOV_ST_PARCELA AS PARC, TO_CHAR(C.MOV_DT_VENCTO,'YYYY-MM-DD') AS VENCTO,
               TO_CHAR(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO),'YYYY-MM-DD') AS PRORROG, C.MOV_RE_VALOR AS VALOR, C.SALDO_EM_ABERTO AS SALDO
          FROM MEGA.FIN_VW_CONTASPAGAR C
         WHERE C.ORG_IN_CODIGO = ${num(t.ORG)} AND C.AGN_IN_CODIGO = ${num(t.AGN)} AND C.FPA_IN_NUMERO = ${num(t.FPA)}
           AND C.FPA_TPD_ST_CODIGO = '${esc(t.FPA_TPD)}' AND C.SER_ST_CODIGO = '${esc(t.SER)}' AND C.SER_IN_SEQUENCIA = ${num(t.SERSEQ)}
           AND C.FPA_IN_CONTADOR = ${num(t.CONT)}
         ORDER BY C.MOV_ST_PARCELA`) : [];
    const pago = bxR.reduce((x, b) => x + num(b.VALOR), 0);
    const ultBx = bxR[bxR.length - 1];
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const du = t.DIA_UTIL ? new Date(t.DIA_UTIL + 'T00:00:00') : null;
    const atraso = du ? Math.round(((num(t.SALDO) > 0 || !ultBx ? hoje : new Date(ultBx.DT + 'T00:00:00')) - du) / 86400000) : null;
    return {
      lancto: num(t.LANCTO), org: num(t.ORG), fil_id: num(t.FIL), agn_id: num(t.AGN), fornecedor: t.FORN || `Fornecedor ${t.AGN}`, cnpj: t.CNPJ || '',
      documento: t.DOC, parcela: t.PARC, tipo: t.TPD, tipo_desc: t.TPD_DESC || '', emissao: t.EMISSAO, entrada: t.ENTRADA,
      vencto: t.VENCTO, prorrogado: t.PRORROG, dia_util: t.DIA_UTIL, valor: num(t.VALOR), saldo: num(t.SALDO), pago,
      situacao: num(t.SALDO) <= 0 ? 'Pago' : pago > 0 ? 'Pago parcial' : 'Em aberto', atraso,
      reconhecido: t.REC === 'S', aprovado: t.APROV === 'S', historico: t.HIST || '', codigo_barras: t.BARRAS || '', incluido_em: t.INCL,
      fiscal: { sigla: t.DOCF || null, visao: t.DOCF ? 'Fiscal' : 'PRO', nota: t.NOTA || null, chave: t.CHAVE || null, pedido: t.PEDIDO ? num(t.PEDIDO) : null },
      documento_origem: { numero: t.FPA ? num(t.FPA) : null, tipo: t.FPA_TPD || '', serie: t.SER || '', emissao: t.FPA_EMISSAO || null, valor: num(t.FPA_VALOR), parcelas: t.NPARC != null ? num(t.NPARC) : null },
      parcelas: parcR.map(r => ({ lancto: num(r.LANCTO), parcela: r.PARC, vencto: r.VENCTO, prorrogado: r.PRORROG, valor: num(r.VALOR), saldo: num(r.SALDO), atual: num(r.LANCTO) === l })),
      baixas: bxR.map(b => ({ lancto: num(b.BX), data: b.DT, valor: num(b.VALOR), tipo: b.TPD, forma: b.FORMA || '', conta: b.CONTA || '', historico: b.HIST || '', incluido_em: b.INCL })),
      rateio: rtR.map(r => ({ classe_cod: r.CLA_COD || '', classe: r.CLA || '', cc_cod: r.CUS_COD || '', centro_custo: r.CUS || '', projeto_cod: r.PRJ_COD || '', projeto: r.PRJ || '', valor: num(r.VL) }))
    };
  });

  // [11/12/2026 macmini] PAINEL DE PAGAMENTOS (pedido da Quality na devolutiva de 08/12; resposta 5: inclui PRO, grupo e folha).
  // modo=P: cada BAIXA com data de pagamento no periodo · modo=V: cada TITULO com vencimento (prorrogado) no periodo, pago ou nao.
  // cla/cc/prj = codigo extenso da classe financeira / centro de custo / projeto (FIN_VW_RATEIOMOVTO): o valor da linha vira a parte
  // rateada para o que foi escolhido (titulo rateado aparece com o valor proporcional). Limite 15.000 linhas.
  let cacheOpc = null;   // lista muda pouco: 1 h em memoria (a consulta leva ~5 s)
  app.get('/pagamentos/rateio-opcoes', guard, async () => {
    if (cacheOpc && Date.now() - cacheOpc.t < 3600000) return cacheOpc.v;
    const [cl, cc, pj] = await Promise.all(['CLA', 'CUS', 'PRO'].map(x => megaQuery(`
      SELECT R.${x}_ST_EXTENSO AS COD, MAX(R.${x}_ST_DESCRICAO) AS DESCR, COUNT(*) AS QT
        FROM MEGA.FIN_VW_RATEIOMOVTO R
       WHERE R.MOV_IN_NUMLANCTO IN (SELECT C.MOV_IN_NUMLANCTO FROM MEGA.FIN_VW_CONTASPAGAR C WHERE C.MOV_DT_DATADOCTO >= ADD_MONTHS(TRUNC(SYSDATE), -24))
         AND R.${x}_ST_EXTENSO IS NOT NULL
       GROUP BY R.${x}_ST_EXTENSO ORDER BY 1`)));
    const m = rows => rows.map(r => ({ id: r.COD, nome: `${r.COD} · ${r.DESCR || ''}`, qt: num(r.QT) }));
    cacheOpc = { t: Date.now(), v: { classes: m(cl), centros: m(cc), projetos: m(pj) } };
    return cacheOpc.v;
  });

  app.get('/pagamentos/pagos', guard, async (req) => {
    const qy = req.query || {};
    const f = filtro({ ...qy, folha: qy.folha ?? 'S', grupo: qy.grupo ?? 'S', fisco: qy.fisco ?? 'S' });
    const modo = qy.modo === 'V' ? 'V' : 'P';
    const hoje = new Date(); const ini = new Date(hoje.getFullYear(), hoje.getMonth(), 1);
    const iso = d => d.toISOString().slice(0, 10);
    const de = f.de || iso(ini), ate = f.ate || iso(hoje);
    const cod = v => (/^[\w.\-]{1,40}$/.test(String(v || '')) ? String(v) : null);
    const cla = cod(qy.cla), cc = cod(qy.cc), prj = cod(qy.prj), agn = qsafeN(qy.agn);
    const temRat = !!(cla || cc || prj);
    const condRat = [cla && `R.CLA_ST_EXTENSO = '${cla}'`, cc && `R.CUS_ST_EXTENSO = '${cc}'`, prj && `R.PRO_ST_EXTENSO = '${prj}'`].filter(Boolean).join(' AND ');
    const wT = `${wTit({ ...f, de: null, ate: null }, 'T')}${agn ? ` AND T.AGN_IN_CODIGO = ${agn}` : ''}`;
    // forma e conta de UMA baixa (alias informado)
    const forma = b => `(SELECT MAX(SUBSTR(D.TPD_ST_DESCRICAO,1,40)) FROM MEGA.FIN_REFERENCIAFIN R2, MEGA.FIN_MOVIMENTO M, MEGA.FIN_TIPO_DOCUMENTO D
        WHERE R2.ORG_IN_CODIGO = ${b}.ORG_IN_CODIGO AND R2.MOV_SEQ_IN_CODIGO = ${b}.MOV_SEQ_IN_CODIGO AND R2.MOV_IN_NUMLANCTO = ${b}.MOV_IN_NUMLANCTO
          AND R2.REF_ST_TIPO = 'BXFINCPA' AND M.MOV_SEQ_IN_CODIGO = R2.REF_MOV_SEQ_IN_CODIGO AND M.MOV_IN_NUMLANCTO = R2.REF_MOV_IN_NUMLANCTO
          AND D.TPD_ST_CODIGO (+) = M.TPD_ST_CODIGO)`;
    const conta = b => `(SELECT MAX(SUBSTR(NVL(A.AGN_ST_FANTASIA, A.AGN_ST_NOME),1,50)) FROM MEGA.FIN_REFERENCIAFIN R2, MEGA.FIN_MOVIMENTO M, MEGA.GLO_AGENTES A
        WHERE R2.ORG_IN_CODIGO = ${b}.ORG_IN_CODIGO AND R2.MOV_SEQ_IN_CODIGO = ${b}.MOV_SEQ_IN_CODIGO AND R2.MOV_IN_NUMLANCTO = ${b}.MOV_IN_NUMLANCTO
          AND R2.REF_ST_TIPO = 'BXFINCPA' AND M.MOV_SEQ_IN_CODIGO = R2.REF_MOV_SEQ_IN_CODIGO AND M.MOV_IN_NUMLANCTO = R2.REF_MOV_IN_NUMLANCTO
          AND A.AGN_IN_CODIGO (+) = M.AGN_IN_CODIGO)`;
    // rateio: classe principal (maior valor) + parte que casa com o filtro
    const RT = `(SELECT R.MOV_IN_NUMLANCTO AS L,
                        MAX(R.CLA_ST_DESCRICAO) KEEP (DENSE_RANK FIRST ORDER BY R.PRO_RE_VALOR DESC) AS CLA,
                        MAX(R.CUS_ST_DESCRICAO) KEEP (DENSE_RANK FIRST ORDER BY R.PRO_RE_VALOR DESC) AS CUS,
                        MAX(R.PRO_ST_DESCRICAO) KEEP (DENSE_RANK FIRST ORDER BY R.PRO_RE_VALOR DESC) AS PRJ,
                        COUNT(*) AS N, SUM(R.PRO_RE_VALOR) AS VT,
                        SUM(${temRat ? `CASE WHEN ${condRat} THEN R.PRO_RE_VALOR ELSE 0 END` : 'R.PRO_RE_VALOR'}) AS VM
                   FROM MEGA.FIN_VW_RATEIOMOVTO R
                  WHERE R.MOV_IN_NUMLANCTO IN (SELECT TL FROM X)
                  GROUP BY R.MOV_IN_NUMLANCTO)`;
    const LIM = 15000;
    let sql;
    if (modo === 'P') {
      sql = `
        WITH X AS (SELECT R.REF_MOV_IN_NUMLANCTO AS TL, B.MOV_IN_NUMLANCTO AS BL FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
                    WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
                      AND B.MOV_DT_DATADOCTO >= DATE '${de}' AND B.MOV_DT_DATADOCTO < DATE '${ate}' + 1 AND ${wT})
        SELECT * FROM (
          SELECT T.MOV_IN_NUMLANCTO AS LANCTO, B.MOV_IN_NUMLANCTO AS BX, T.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, T.FIL_IN_CODIGO AS FIL,
                 T.MOV_ST_DOCUMENTO AS DOC, T.MOV_ST_PARCELA AS PARC, T.TPD_ST_CODIGO AS TPD, CASE WHEN ${EH_FISCO('T')} THEN 'S' ELSE 'N' END AS FISCO,
                 TO_CHAR(T.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS EMISSAO, TO_CHAR(NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO),'YYYY-MM-DD') AS VENCTO,
                 TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS PAGTO, T.MOV_RE_VALOR AS VALOR, B.MOV_RE_VALOR AS PAGO,
                 TRUNC(B.MOV_DT_DATADOCTO) - ${DVx('T')} AS ATRASO, ${forma('B')} AS FORMA, ${conta('B')} AS CONTA,
                 SUBSTR(NVL(B.MOV_ST_COMPLHIST, T.MOV_ST_COMPLHIST),1,120) AS HIST, ${DOCF('T')} AS DOCF,
                 RT.CLA, RT.CUS, RT.PRJ, RT.N AS NRAT, RT.VT, RT.VM, 0 AS SALDO
            FROM X, MEGA.FIN_MOVIMENTO T, MEGA.FIN_MOVIMENTO B, MEGA.GLO_AGENTES G, ${RT} RT
           WHERE T.MOV_IN_NUMLANCTO = X.TL AND B.MOV_IN_NUMLANCTO = X.BL AND G.AGN_IN_CODIGO (+) = T.AGN_IN_CODIGO AND RT.L (+) = T.MOV_IN_NUMLANCTO
             ${temRat ? 'AND RT.VM > 0' : ''}
           ORDER BY B.MOV_DT_DATADOCTO, ${NOME}
        ) WHERE ROWNUM <= ${LIM}`;
    } else {
      sql = `
        WITH X AS (SELECT T.MOV_IN_NUMLANCTO AS TL FROM MEGA.FIN_VW_CONTASPAGAR T
                    WHERE NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO) >= DATE '${de}' AND NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO) < DATE '${ate}' + 1 AND ${wT})
        SELECT * FROM (
          SELECT T.MOV_IN_NUMLANCTO AS LANCTO, NULL AS BX, T.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, T.FIL_IN_CODIGO AS FIL,
                 T.MOV_ST_DOCUMENTO AS DOC, T.MOV_ST_PARCELA AS PARC, T.TPD_ST_CODIGO AS TPD, CASE WHEN ${EH_FISCO('T')} THEN 'S' ELSE 'N' END AS FISCO,
                 TO_CHAR(T.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS EMISSAO, TO_CHAR(NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO),'YYYY-MM-DD') AS VENCTO,
                 TO_CHAR(BX.DT,'YYYY-MM-DD') AS PAGTO, T.MOV_RE_VALOR AS VALOR, NVL(BX.VL,0) AS PAGO, T.SALDO_EM_ABERTO AS SALDO,
                 CASE WHEN T.SALDO_EM_ABERTO > 0 THEN GREATEST(TRUNC(SYSDATE) - ${DVx('T')}, 0) ELSE TRUNC(BX.DT) - ${DVx('T')} END AS ATRASO,
                 BX.FORMA, BX.CONTA, SUBSTR(T.MOV_ST_COMPLHIST,1,120) AS HIST, ${DOCF('T')} AS DOCF,
                 RT.CLA, RT.CUS, RT.PRJ, RT.N AS NRAT, RT.VT, RT.VM
            FROM X, MEGA.FIN_VW_CONTASPAGAR T, MEGA.GLO_AGENTES G, ${RT} RT,
                 (SELECT R.REF_MOV_IN_NUMLANCTO AS TL, SUM(B.MOV_RE_VALOR) AS VL, MAX(B.MOV_DT_DATADOCTO) AS DT,
                         MAX(${forma('B')}) KEEP (DENSE_RANK LAST ORDER BY B.MOV_DT_DATADOCTO, B.MOV_IN_NUMLANCTO) AS FORMA,
                         MAX(${conta('B')}) KEEP (DENSE_RANK LAST ORDER BY B.MOV_DT_DATADOCTO, B.MOV_IN_NUMLANCTO) AS CONTA
                    FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B
                   WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND R.REF_MOV_IN_NUMLANCTO IN (SELECT TL FROM X)
                   GROUP BY R.REF_MOV_IN_NUMLANCTO) BX
           WHERE T.MOV_IN_NUMLANCTO = X.TL AND G.AGN_IN_CODIGO (+) = T.AGN_IN_CODIGO AND RT.L (+) = T.MOV_IN_NUMLANCTO AND BX.TL (+) = T.MOV_IN_NUMLANCTO
             ${temRat ? 'AND RT.VM > 0' : ''}
           ORDER BY NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO), ${NOME}
        ) WHERE ROWNUM <= ${LIM}`;
    }
    const rows = await megaQuery(sql);
    const folhaSet = new Set(FOLHA_IDS), grpSet = new Set(GRUPO_IDS);
    const linhas = rows.map(r => {
      // fator do rateio: parte do titulo que caiu na classe/CC/projeto escolhidos
      const fator = temRat && num(r.VT) > 0 ? Math.min(1, num(r.VM) / num(r.VT)) : 1;
      return {
        lancto: num(r.LANCTO), baixa: r.BX != null ? num(r.BX) : null, agn_id: num(r.AGN), fornecedor: r.FORN || `Fornecedor ${r.AGN}`, fil_id: num(r.FIL),
        documento: r.DOC, parcela: r.PARC, tipo: r.TPD, emissao: r.EMISSAO, vencto: r.VENCTO, pagamento: r.PAGTO || null,
        valor: Math.round(num(r.VALOR) * fator * 100) / 100, pago: Math.round(num(r.PAGO) * fator * 100) / 100, saldo: Math.round(num(r.SALDO) * fator * 100) / 100,
        atraso: r.ATRASO != null ? num(r.ATRASO) : null, forma: r.FORMA || '', conta: r.CONTA || '', hist: r.HIST || '',
        doc_fiscal: r.DOCF || 'PRO', classe: r.CLA || '', centro_custo: r.CUS || '', projeto: r.PRJ || '', rateado: num(r.NRAT) > 1, fator: Math.round(fator * 10000) / 10000,
        grupo: grpSet.has(num(r.AGN)), folha: folhaSet.has(num(r.AGN)) || r.TPD === 'FOLHA', fisco: r.FISCO === 'S'
      };
    });
    return { modo, de, ate, filtro: f, limite: LIM, cortado: rows.length >= LIM, linhas };
  });

  // [04/12/2026] Fornecedor aleatorio para o exemplo da tela de Ajuda: terceiro, com saldo, compras e pagamentos
  // =========================================================================================================
  // [29/12/2026 macbook] PAINEL DE ORCAMENTO (devolutiva da Quality de 15/12, topico 3). Fontes, medidas na base em 29/12:
  //   ORC_SALDOAUXILIAR (ORG_IN_CODIGO = FILIAL, periodo, dia) -> ORC_SALDOS (movimento do dia por conta x CC x projeto).
  //   Na conta orcamentaria a VERBA entra no DEBITO (contrapartida 824 no credito) e a APROVACAO de pedido entra no CREDITO:
  //   orcado = VLDEVEDOR-VLCREDOR · ajuste de verba = AJUSTEVERBAD-C · transferencia = TRANSFD-C · aprovado = APROVADOC-D.
  //   Realizado contabil/financeiro do modulo esta ZERADO na Quality (ninguem lanca): o REALIZADO vem do contas a pagar
  //   (FIN_VW_CONTASPAGAR, inclui pagos) rateado por classe financeira (FIN_VW_RATEIOMOVTO) e levado a conta orcamentaria pelo
  //   de-para ORC_RELACIONA_FINANC (1:1, mesmo reduzido). COMPROMETIDO = aprovacoes de pedido cujo item ainda esta aberto
  //   (ITP_ST_SITUACAO PA/AA/AO); item PB (recebido) ja virou titulo e conta no realizado - sem dupla contagem.
  //   ORCADO PADRAO: 15.803 lancamentos de exatamente R$ 1.000.000 por conta/mes (e 36 mil transferencias iguais) sao carga
  //   ficticia; vem separados (orcado_padrao / transf_padrao) e a tela oculta por padrao. Centro de custo no orcamento tem 2-3 CCs: fora.
  const MESRE = /^\d{4}-\d{2}$/;
  // [29/12/2026] periodos como estao cadastrados no Mega (descricao da organizacao 10; as outras orgs escrevem "Janeiro 2027", "ABRIL 2027"...)
  const permap = orc => `(SELECT PER_SEQ_IN_CODIGO AS SEQ, PER_IN_CODIGO AS PER, TO_CHAR(MIN(PER_DT_INICIAL),'YYYY-MM') AS MES,
                                 NVL(MAX(CASE WHEN ORG_IN_CODIGO = 10 THEN PER_ST_DESCRICAO END), MIN(PER_ST_DESCRICAO)) AS DESCR
                           FROM MEGA.ORC_PERIODO WHERE ORC_IN_CODIGO = ${orc} AND PER_IN_NIVEL = 2 AND PER_DT_INICIAL IS NOT NULL
                          GROUP BY PER_SEQ_IN_CODIGO, PER_IN_CODIGO)`;
  let planoCache = null, planoEm = 0;
  async function planoOrc() {
    if (planoCache && Date.now() - planoEm < 3600000) return planoCache;
    const r = await megaQuery(`SELECT PLA_IN_REDUZIDO AS C, MAX(PLA_ST_DESCRICAO) AS D, MAX(PLA_ST_EXTENSO) AS E, MAX(PLA_CH_NATUREZADC) AS N, MAX(PLA_IN_NIVEL) AS NV FROM MEGA.ORC_PLANO_CONTA GROUP BY PLA_IN_REDUZIDO`);
    planoCache = new Map(r.map(x => [num(x.C), { descr: x.D, ext: x.E || '', nat: x.N, nivel: num(x.NV) }])); planoEm = Date.now();
    return planoCache;
  }
  // grupo 12 = SAIDA DE RECURSOS (despesas, o que o contas a pagar realiza). 11 = ENTRADA DE RECURSOS (receitas e deducoes), 13 = COMPENSACOES.
  const grupoDe = ext => (ext || '').slice(0, 2);
  const GRUPOS = { 11: 'Entrada de recursos', 12: 'Saída de recursos', 13: 'Compensações', 9: 'Não utilizada', 98: 'Não utilizada', 99: 'Não utilizada' };
  let orcCache = null, orcCacheEm = 0;
  async function listaOrcamentos() {
    if (orcCache && Date.now() - orcCacheEm < 3600000) return orcCache;
    const r = await megaQuery(`SELECT ORC_IN_CODIGO AS COD, MAX(ORC_ST_DESCRICAO) AS NOME, TO_CHAR(MIN(ORC_DT_VALIDADEINI),'YYYY-MM-DD') AS INI, TO_CHAR(MAX(ORC_DT_VALIDADEFIN),'YYYY-MM-DD') AS FIM,
                                 (SELECT COUNT(*) FROM MEGA.ORC_LANCAMENTO L WHERE L.ORC_IN_CODIGO = O.ORC_IN_CODIGO AND L.PDC_IN_CODIGO IS NOT NULL) AS QT_PED
                            FROM MEGA.ORC_ORCAMENTO O GROUP BY ORC_IN_CODIGO ORDER BY ORC_IN_CODIGO`);
    orcCache = r.map(x => ({ cod: num(x.COD), nome: x.NOME, ini: x.INI, fim: x.FIM, qt_pedidos: num(x.QT_PED) })); orcCacheEm = Date.now();
    return orcCache;
  }
  function filtroOrc(qs = {}) {
    const ano = new Date().getFullYear();
    const orc = qsafeN(qs.orc) ?? 1;
    const de = MESRE.test(qs.de || '') ? qs.de : `${ano}-01`, ate = MESRE.test(qs.ate || '') ? qs.ate : `${ano}-12`;
    const fils = [...new Set(String(qs.fil || '').split(',').map(qsafeN).filter(n => n != null))].slice(0, 200);
    const pers = [...new Set(String(qs.per || '').split(',').map(qsafeN).filter(n => n != null))].slice(0, 60);   // codigos de ORC_PERIODO (nivel 2)
    return { orc, de: de <= ate ? de : ate, ate: de <= ate ? ate : de, pers, fils, so_ajuste: qs.ajuste === 'S', ocultar_padrao: qs.padrao !== 'S', todos_grupos: qs.todos === 'S' };
  }
  // periodos escolhidos: por codigo (seletor da tela) ou por faixa de meses (de/ate). Devolve a condicao no mapa pm e os meses para o contas a pagar.
  async function resolvePeriodos(f) {
    const todos = (await megaQuery(`SELECT MES, PER, DESCR FROM ${permap(f.orc)} ORDER BY MES`)).map(r => ({ per: num(r.PER), mes: r.MES, descr: r.DESCR || r.MES }));
    const sel = f.pers.length ? todos.filter(p => f.pers.includes(p.per)) : todos.filter(p => p.mes >= f.de && p.mes <= f.ate);
    const meses = sel.map(p => p.mes);
    const wPm = sel.length ? `pm.PER IN (${sel.map(p => p.per).join(',')})` : `1 = 0`;
    const wDt = meses.length
      ? `C.MOV_DT_DATADOCTO >= TO_DATE('${meses[0]}-01','YYYY-MM-DD') AND C.MOV_DT_DATADOCTO < ADD_MONTHS(TO_DATE('${meses[meses.length - 1]}-01','YYYY-MM-DD'), 1)
         AND TO_CHAR(C.MOV_DT_DATADOCTO,'YYYY-MM') IN (${meses.map(m => `'${m}'`).join(',')}) AND NVL(C.TPD_ST_CODIGO,'#') NOT IN ('PREVPDC','PREV')`
      : `1 = 0`;
    return { todos, sel, meses, wPm, wDt };
  }
  const wFilA = f => f.fils.length ? `AND a.ORG_IN_CODIGO IN (${f.fils.join(',')})` : '';
  const wFilIt = f => f.fils.length ? `AND it.FIL_IN_CODIGO IN (${f.fils.join(',')})` : '';
  const wFilC = f => f.fils.length ? `AND C.FIL_IN_CODIGO IN (${f.fils.join(',')})` : '';
  const wDtC = (f, P) => P.wDt;
  const DEPARA = `MEGA.ORC_RELACIONA_FINANC rf`;
  const wDepara = `rf.FIN_CLA_TAB_IN_CODIGO (+) = R.CLA_TAB_IN_CODIGO AND rf.FIN_CLA_PAD_IN_CODIGO (+) = R.CLA_PAD_IN_CODIGO AND rf.FIN_CLA_IDE_ST_CODIGO (+) = R.CLA_IDE_ST_CODIGO AND rf.FIN_CLA_IN_REDUZIDO (+) = R.CLA_IN_REDUZIDO`;

  app.get('/pagamentos/orcamento', guard, async (req) => {
    const f = filtroOrc(req.query);
    const PM = permap(f.orc);
    const P = await resolvePeriodos(f);
    const [orcs, saldR, compR, realR, plano] = await Promise.all([
      listaOrcamentos(),
      megaQuery(`
        SELECT s.PLA_IN_REDUZIDO AS CONTA, MAX(p.PLA_ST_DESCRICAO) AS DESCR, MAX(p.PLA_IN_NIVEL) AS NIVEL,
               SUM(s.SLD_RE_VLDEVEDOR - s.SLD_RE_VLCREDOR) AS ORCADO,
               SUM(CASE WHEN s.SLD_RE_VLDEVEDOR = 1000000 THEN s.SLD_RE_VLDEVEDOR WHEN s.SLD_RE_VLDEVEDOR >= 1000000000 THEN s.SLD_RE_VLDEVEDOR
                        WHEN REGEXP_LIKE(NVL(p.PLA_ST_EXTENSO,'x'),'^[0-9]+$') THEN CASE WHEN s.SLD_RE_VLDEVEDOR = TO_NUMBER(p.PLA_ST_EXTENSO) THEN s.SLD_RE_VLDEVEDOR ELSE 0 END ELSE 0 END)
             - SUM(CASE WHEN s.SLD_RE_VLCREDOR = 1000000 OR s.SLD_RE_VLCREDOR >= 1000000000 THEN s.SLD_RE_VLCREDOR ELSE 0 END) AS ORCADO_PADRAO,
               MAX(p.PLA_ST_EXTENSO) AS EXT,
               SUM(s.SLD_RE_AJUSTEVERBAD - s.SLD_RE_AJUSTEVERBAC) AS AJUSTE,
               SUM(s.SLD_RE_TRANSFD - s.SLD_RE_TRANSFC) AS TRANSF,
               SUM(CASE WHEN s.SLD_RE_TRANSFD = 1000000 OR s.SLD_RE_TRANSFD >= 1000000000 THEN s.SLD_RE_TRANSFD ELSE 0 END) - SUM(CASE WHEN s.SLD_RE_TRANSFC = 1000000 OR s.SLD_RE_TRANSFC >= 1000000000 THEN s.SLD_RE_TRANSFC ELSE 0 END) AS TRANSF_PADRAO,
               SUM(s.SLD_RE_APROVADOC - s.SLD_RE_APROVADOD) AS APROVADO,
               SUM(s.SLD_RE_RESERVAC - s.SLD_RE_RESERVAD) AS RESERVA,
               SUM(s.SLD_RE_FINANCC - s.SLD_RE_FINANCD + s.SLD_RE_CONTABILC - s.SLD_RE_CONTABILD) AS REAL_MODULO,
               COUNT(DISTINCT a.ORG_IN_CODIGO) AS QT_FIL, COUNT(DISTINCT CASE WHEN s.SLD_RE_VLDEVEDOR > 0 THEN a.PER_IN_CODIGO END) AS QT_MESES
          FROM MEGA.ORC_SALDOAUXILIAR a, MEGA.ORC_SALDOS s, ${PM} pm, MEGA.ORC_PLANO_CONTA p
         WHERE s.SAUX_IN_NUMERO = a.SAUX_IN_NUMERO AND a.ORC_IN_CODIGO = ${f.orc}
           AND pm.SEQ = a.PER_SEQ_IN_CODIGO AND pm.PER = a.PER_IN_CODIGO AND ${P.wPm} ${wFilA(f)}
           AND p.PLA_TAB_IN_CODIGO (+) = s.PLA_TAB_IN_CODIGO AND p.PLA_PAD_IN_CODIGO (+) = s.PLA_PAD_IN_CODIGO
           AND p.PLA_IDE_ST_CODIGO (+) = s.PLA_IDE_ST_CODIGO AND p.PLA_IN_REDUZIDO (+) = s.PLA_IN_REDUZIDO
           AND NVL(p.PLA_ST_DESCRICAO,'x') NOT LIKE 'CONTRA PARTIDA%'
         GROUP BY s.PLA_IN_REDUZIDO`),
      megaQuery(`
        SELECT it.CRE_IN_REDUZIDO AS CONTA, SUM(it.ITE_RE_VALOR) AS VL, COUNT(*) AS QT, COUNT(DISTINCT l.ORG_IN_CODIGO || '-' || l.PDC_IN_CODIGO) AS PEDIDOS
          FROM MEGA.ORC_LANCAMENTO l, MEGA.ORC_ITEM_LANCAMENTO it, ${PM} pm, MEGA.EST_ITENSPEDCOMPRA ip
         WHERE l.ORC_IN_CODIGO = ${f.orc} AND l.LAN_CH_TIPOORC = 'A' AND l.PDC_IN_CODIGO IS NOT NULL
           AND it.ORG_IN_CODIGO = l.ORG_IN_CODIGO AND it.LAN_TAB_IN_CODIGO = l.LAN_TAB_IN_CODIGO AND it.LAN_SEQ_IN_CODIGO = l.LAN_SEQ_IN_CODIGO AND it.LAN_IN_CODIGO = l.LAN_IN_CODIGO
           AND pm.SEQ = l.PER_SEQ_IN_CODIGO AND pm.PER = l.PER_IN_CODIGO AND ${P.wPm} ${wFilIt(f)}
           AND ip.ORG_IN_CODIGO = l.ORG_IN_CODIGO AND ip.SER_TAB_IN_CODIGO = l.SER_TAB_IN_CODIGO AND ip.SER_IN_SEQUENCIA = l.SER_IN_SEQUENCIA
           AND ip.PDC_IN_CODIGO = l.PDC_IN_CODIGO AND ip.ITP_IN_SEQUENCIA = l.ITP_IN_SEQUENCIA AND ip.ITP_ST_SITUACAO IN ('PA','AA','AO')
         GROUP BY it.CRE_IN_REDUZIDO`),
      // realizado por conta + titulos sem classe (-2) numa passada so (a versao com NOT EXISTS separado custava mais 7 s)
      megaQuery(`
        SELECT CASE WHEN R.MOV_IN_NUMLANCTO IS NULL THEN -2 ELSE NVL(rf.ORC_PLA_IN_REDUZIDO, -1) END AS CONTA, MAX(R.CLA_ST_DESCRICAO) AS CLASSE_DESCR,
               SUM(CASE WHEN R.MOV_IN_NUMLANCTO IS NULL THEN C.MOV_RE_VALOR ELSE R.PRO_RE_VALOR END) AS VL, COUNT(DISTINCT C.MOV_IN_NUMLANCTO) AS QT
          FROM MEGA.FIN_VW_CONTASPAGAR C, MEGA.FIN_VW_RATEIOMOVTO R, ${DEPARA}
         WHERE R.MOV_IN_NUMLANCTO (+) = C.MOV_IN_NUMLANCTO AND ${wDepara} AND ${wDtC(f, P)} ${wFilC(f)}
         GROUP BY CASE WHEN R.MOV_IN_NUMLANCTO IS NULL THEN -2 ELSE NVL(rf.ORC_PLA_IN_REDUZIDO, -1) END`),
      planoOrc()
    ]);
    const contas = new Map();
    const get = (c, descr) => { const k = num(c); if (!contas.has(k)) contas.set(k, { conta: k, descr: descr || plano.get(k)?.descr || (k === -1 ? '(títulos com classe sem de-para para o orçamento)' : `Conta ${k}`), ext: plano.get(k)?.ext || '', orcado: 0, orcado_padrao: 0, ajuste: 0, transf: 0, transf_padrao: 0, aprovado: 0, reserva: 0, real_modulo: 0, comprometido: 0, qt_pedidos: 0, qt_itens: 0, realizado: 0, qt_titulos: 0, qt_fil: 0, qt_meses: 0 }); return contas.get(k); };
    for (const r of saldR) { const x = get(r.CONTA, r.DESCR); x.orcado += num(r.ORCADO); x.orcado_padrao += num(r.ORCADO_PADRAO); x.ajuste += num(r.AJUSTE); x.transf += num(r.TRANSF); x.transf_padrao += num(r.TRANSF_PADRAO); x.aprovado += num(r.APROVADO); x.reserva += num(r.RESERVA); x.real_modulo += num(r.REAL_MODULO); x.qt_fil = num(r.QT_FIL); x.qt_meses = num(r.QT_MESES); }
    for (const r of compR) { const x = get(r.CONTA); x.comprometido += num(r.VL); x.qt_itens += num(r.QT); x.qt_pedidos += num(r.PEDIDOS); }
    const semR = realR.find(r => num(r.CONTA) === -2);
    for (const r of realR) { if (num(r.CONTA) === -2) continue; const x = get(r.CONTA); if (/^Conta \d/.test(x.descr)) x.descr = r.CLASSE_DESCR || x.descr; x.realizado += num(r.VL); x.qt_titulos += num(r.QT); }
    const linhas = [...contas.values()].map(x => {
      const orc = f.ocultar_padrao ? x.orcado - x.orcado_padrao : x.orcado;
      const trf = f.ocultar_padrao ? x.transf - x.transf_padrao : x.transf;
      const final = orc + x.ajuste + trf, usado = x.comprometido + x.realizado;
      return { ...x, grupo: grupoDe(x.ext), grupo_nome: GRUPOS[grupoDe(x.ext)] || (x.ext ? `Grupo ${grupoDe(x.ext)}` : '—'), orcado_exibido: orc, transf_exibida: trf, orcado_final: final, usado, saldo: final - usado,
               pct_usado: final > 0 ? Math.round(usado / final * 1000) / 10 : null, pct_comprometido: final > 0 ? Math.round(x.comprometido / final * 1000) / 10 : null,
               tem_ajuste: Math.abs(x.ajuste) > 0.005, padrao: x.orcado_padrao > 0 && Math.abs(x.orcado - x.orcado_padrao) < 0.005 };
    }).filter(x => f.todos_grupos || x.conta === -1 || grupoDe(x.ext) === '12')
      .filter(x => !f.so_ajuste || x.tem_ajuste)
      .filter(x => Math.abs(x.orcado_final) > 0.005 || x.usado > 0.005 || x.comprometido > 0.005)
      .sort((a, b) => b.orcado_final - a.orcado_final);
    const soma = k => linhas.reduce((s, x) => s + num(x[k]), 0);
    const tot = { orcado: soma('orcado_exibido'), ajuste: soma('ajuste'), transf: soma('transf_exibida'), orcado_final: soma('orcado_final'), comprometido: soma('comprometido'), realizado: soma('realizado'), usado: soma('usado'), saldo: soma('saldo'),
                  orcado_padrao_oculto: f.ocultar_padrao ? [...contas.values()].reduce((s, x) => s + x.orcado_padrao + x.transf_padrao, 0) : 0,
                  qt_contas: linhas.length, qt_pedidos: soma('qt_pedidos'), qt_titulos: soma('qt_titulos'), sem_rateio_vl: num(semR?.VL), sem_rateio_qt: num(semR?.QT),
                  fora_grupo12: f.todos_grupos ? 0 : [...contas.values()].filter(x => grupoDe(x.ext) !== '12' && x.conta !== -1).reduce((s, x) => s + x.realizado + x.comprometido, 0) };
    tot.pct_usado = tot.orcado_final > 0 ? Math.round(tot.usado / tot.orcado_final * 1000) / 10 : null;
    const estouradas = linhas.filter(x => x.orcado_final > 0 && x.saldo < 0).sort((a, b) => a.saldo - b.saldo);
    const semVerba = linhas.filter(x => x.orcado_final <= 0.005 && x.usado > 0);
    const orcNome = orcs.find(o => o.cod === f.orc)?.nome || `Orçamento ${f.orc}`;
    const rotPer = P.sel.length === 0 ? 'nenhum período' : P.sel.length === 1 ? P.sel[0].descr : P.sel.length <= 3 ? P.sel.map(p => p.descr).join(', ') : `${P.sel[0].descr} a ${P.sel[P.sel.length - 1].descr} (${P.sel.length} períodos)`;
    const resumo = [];
    resumo.push(`${orcNome}, ${rotPer}, ${f.fils.length ? `filial ${f.fils.join(', ')}` : 'todas as filiais'}: verba de ${fmtR(tot.orcado_final)} em ${tot.qt_contas} contas (${fmtR(tot.orcado)} orçado${Math.abs(tot.ajuste) > 0.005 ? `, ${fmtR(tot.ajuste)} de ajuste de verba` : ''}${Math.abs(tot.transf) > 0.005 ? `, ${fmtR(tot.transf)} de transferências` : ''}). Comprometido em pedidos ainda abertos: ${fmtR(tot.comprometido)} (${fmtN(tot.qt_pedidos)} pedidos). Realizado em títulos do contas a pagar emitidos no período: ${fmtR(tot.realizado)} (${fmtN(tot.qt_titulos)} títulos). Saldo disponível: ${fmtR(tot.saldo)}${tot.pct_usado != null ? ` — ${tot.pct_usado}% da verba já usada ou comprometida` : ''}.`);
    if (estouradas.length) resumo.push(`${estouradas.length} conta(s) já passaram da verba: ${estouradas.slice(0, 3).map(x => `${x.descr} (${fmtR(-x.saldo)} além)`).join('; ')}${estouradas.length > 3 ? ' e outras' : ''}.`);
    if (semVerba.length) resumo.push(`${semVerba.length} conta(s) têm gasto ou pedido sem nenhuma verba no período (${fmtR(semVerba.reduce((s, x) => s + x.usado, 0))}); aparecem com saldo negativo e sem percentual.`);
    if (tot.orcado_padrao_oculto > 0) resumo.push(`Ficaram ocultos ${fmtR(tot.orcado_padrao_oculto)} de verba-padrão ou implausível (lançamentos de exatamente R$ 1.000.000 por conta e mês, valores acima de R$ 1 bilhão e verbas gravadas com o próprio código da conta, como a 469 na filial 800). Marque "mostrar verba padrão/implausível" para somar.`);
    if (!f.todos_grupos) resumo.push(`Só contas do grupo 12 (Saída de recursos). As contas de Entrada de recursos e Compensações${tot.fora_grupo12 > 0 ? ` (${fmtR(tot.fora_grupo12)} de títulos e pedidos no período)` : ''} entram com "incluir entradas e compensações".`);
    if (tot.sem_rateio_vl > 0) resumo.push(`${fmtN(tot.sem_rateio_qt)} título(s) do período (${fmtR(tot.sem_rateio_vl)}) não têm classe financeira e por isso não entram no realizado de nenhuma conta.`);
    resumo.push(`Como ler: orçado, ajuste e transferência vêm do módulo orçamentário do Mega; comprometido são as aprovações de pedido de compra cujo item ainda não foi recebido; realizado são os títulos do contas a pagar (menos previsões) por classe financeira. Clique na conta para ver os pedidos e os títulos.`);
    return { filtro: { ...f, pers_sel: P.sel.map(p => p.per), meses_sel: P.meses }, orcamentos: orcs, periodos: P.todos, meses: P.todos.map(p => p.mes), resumo, totais: tot, contas: linhas };
  });

  // explosao de uma conta: pedidos em aberto (comprometido) e titulos do periodo (realizado)
  app.get('/pagamentos/orcamento/conta', guard, async (req) => {
    const f = filtroOrc(req.query);
    const conta = qsafeN(req.query.conta);
    if (conta == null) throw Object.assign(new Error('conta invalida'), { statusCode: 400 });
    const PM = permap(f.orc), LIM = 3000;
    const P = await resolvePeriodos(f);
    const [pedR, titR] = await Promise.all([
      megaQuery(`
        SELECT * FROM (
          SELECT l.ORG_IN_CODIGO AS ORG, l.PDC_IN_CODIGO AS PEDIDO, l.ITP_IN_SEQUENCIA AS ITEM, it.FIL_IN_CODIGO AS FIL, pm.MES, pm.DESCR AS PERIODO,
                 TO_CHAR(pc.PDC_DT_EMISSAO,'YYYY-MM-DD') AS EMISSAO, pc.PDC_ST_SITUACAO AS SIT_PED, ip.ITP_ST_SITUACAO AS SIT_ITEM,
                 pc.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, ip.PRO_IN_CODIGO AS PRODUTO, SUBSTR(pr.PRO_ST_DESCRICAO,1,60) AS PRODUTO_DESCR,
                 ip.ITP_RE_QUANTIDADE AS QTD, it.ITE_RE_VALOR AS VALOR, pc.PDC_RE_TOTALPEDIDO AS TOTAL_PEDIDO
            FROM MEGA.ORC_LANCAMENTO l, MEGA.ORC_ITEM_LANCAMENTO it, ${PM} pm, MEGA.EST_ITENSPEDCOMPRA ip, MEGA.EST_PEDCOMPRAS pc, MEGA.GLO_AGENTES G, MEGA.EST_PRODUTOS pr
           WHERE l.ORC_IN_CODIGO = ${f.orc} AND l.LAN_CH_TIPOORC = 'A' AND l.PDC_IN_CODIGO IS NOT NULL
             AND it.ORG_IN_CODIGO = l.ORG_IN_CODIGO AND it.LAN_TAB_IN_CODIGO = l.LAN_TAB_IN_CODIGO AND it.LAN_SEQ_IN_CODIGO = l.LAN_SEQ_IN_CODIGO AND it.LAN_IN_CODIGO = l.LAN_IN_CODIGO
             AND it.CRE_IN_REDUZIDO = ${conta}
             AND pm.SEQ = l.PER_SEQ_IN_CODIGO AND pm.PER = l.PER_IN_CODIGO AND ${P.wPm} ${wFilIt(f)}
             AND ip.ORG_IN_CODIGO = l.ORG_IN_CODIGO AND ip.SER_TAB_IN_CODIGO = l.SER_TAB_IN_CODIGO AND ip.SER_IN_SEQUENCIA = l.SER_IN_SEQUENCIA
             AND ip.PDC_IN_CODIGO = l.PDC_IN_CODIGO AND ip.ITP_IN_SEQUENCIA = l.ITP_IN_SEQUENCIA AND ip.ITP_ST_SITUACAO IN ('PA','AA','AO')
             AND pc.ORG_IN_CODIGO (+) = l.ORG_IN_CODIGO AND pc.SER_TAB_IN_CODIGO (+) = l.SER_TAB_IN_CODIGO AND pc.SER_IN_SEQUENCIA (+) = l.SER_IN_SEQUENCIA AND pc.PDC_IN_CODIGO (+) = l.PDC_IN_CODIGO
             AND G.AGN_TAB_IN_CODIGO (+) = pc.AGN_TAB_IN_CODIGO AND G.AGN_PAD_IN_CODIGO (+) = pc.AGN_PAD_IN_CODIGO AND G.AGN_IN_CODIGO (+) = pc.AGN_IN_CODIGO
             AND pr.PRO_TAB_IN_CODIGO (+) = ip.PRO_TAB_IN_CODIGO AND pr.PRO_PAD_IN_CODIGO (+) = ip.PRO_PAD_IN_CODIGO AND pr.PRO_IN_CODIGO (+) = ip.PRO_IN_CODIGO
           ORDER BY pc.PDC_DT_EMISSAO DESC, l.PDC_IN_CODIGO DESC, l.ITP_IN_SEQUENCIA
        ) WHERE ROWNUM <= ${LIM}`),
      megaQuery(`
        SELECT * FROM (
          SELECT C.MOV_IN_NUMLANCTO AS LANCTO, C.FIL_IN_CODIGO AS FIL, C.MOV_ST_DOCUMENTO AS DOC, C.MOV_ST_PARCELA AS PARC, C.TPD_ST_CODIGO AS TPD,
                 C.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, TO_CHAR(C.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS EMISSAO, TO_CHAR(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO),'YYYY-MM-DD') AS VENCTO,
                 C.MOV_RE_VALOR AS VALOR, R.PRO_RE_VALOR AS VALOR_CLASSE, C.SALDO_EM_ABERTO AS SALDO, R.CLA_IN_REDUZIDO AS CLASSE, SUBSTR(R.CLA_ST_DESCRICAO,1,50) AS CLASSE_DESCR,
                 SUBSTR(R.CUS_ST_DESCRICAO,1,40) AS CCUSTO, SUBSTR(C.MOV_ST_COMPLHIST,1,100) AS HIST
            FROM MEGA.FIN_VW_CONTASPAGAR C, MEGA.FIN_VW_RATEIOMOVTO R, ${DEPARA}, MEGA.GLO_AGENTES G
           WHERE R.MOV_IN_NUMLANCTO = C.MOV_IN_NUMLANCTO AND ${wDepara} AND NVL(rf.ORC_PLA_IN_REDUZIDO, -1) = ${conta} AND ${wDtC(f, P)} ${wFilC(f)}
             AND G.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO
           ORDER BY C.MOV_DT_DATADOCTO DESC, C.MOV_IN_NUMLANCTO DESC
        ) WHERE ROWNUM <= ${LIM}`)
    ]);
    return {
      conta, filtro: f, limite: LIM,
      pedidos: pedR.map(r => ({ org: num(r.ORG), pedido: num(r.PEDIDO), item: num(r.ITEM), fil_id: num(r.FIL), mes: r.MES, periodo: r.PERIODO || r.MES, emissao: r.EMISSAO, sit_pedido: r.SIT_PED, sit_item: r.SIT_ITEM,
        agn_id: num(r.AGN), fornecedor: r.FORN || `Fornecedor ${r.AGN}`, produto: r.PRODUTO ? num(r.PRODUTO) : null, produto_descr: r.PRODUTO_DESCR || '', qtd: num(r.QTD), valor: num(r.VALOR), total_pedido: num(r.TOTAL_PEDIDO) })),
      titulos: titR.map(r => ({ lancto: num(r.LANCTO), fil_id: num(r.FIL), documento: r.DOC, parcela: r.PARC, tipo: r.TPD, agn_id: num(r.AGN), fornecedor: r.FORN || `Fornecedor ${r.AGN}`,
        emissao: r.EMISSAO, vencto: r.VENCTO, valor: num(r.VALOR), valor_classe: num(r.VALOR_CLASSE), saldo: num(r.SALDO), classe: r.CLASSE != null ? num(r.CLASSE) : null, classe_descr: r.CLASSE_DESCR || '', ccusto: r.CCUSTO || '', hist: r.HIST || '' }))
    };
  });

  app.get('/pagamentos/exemplo', guard, async () => {
    const rows = await megaQuery(`
      SELECT * FROM (
        SELECT SC.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, SC.SCORE, SC.CLASSE,
               SC.C_DEPENDENCIA, SC.C_EXPOSICAO, SC.C_COMPORTAMENTO, SC.C_CONDICOES, SC.C_CADASTRO,
               SC.VL_PAGO_12M, SC.QT_PAG_12M, SC.ATRASO_MEDIO_12M, SC.PCT_PRAZO_12M, SC.SHARE_12M,
               SC.VL_COMPRAS_12M, SC.MEDIA_ALT, SC.SHARE_COMPRAS, SC.VL_JUROS_12M, SC.VL_DESC_12M, SC.PRAZO_NEG_MEDIO,
               SC.CH_STATUS_CGC, TO_CHAR(SC.DT_ULT_ATU_CAD,'YYYY-MM-DD') AS DT_ATU, SC.PCT_NR,
               S.SALDO_TOTAL, S.SALDO_VENCIDO, S.SALDO_NR
          FROM MEGA.CCS_TB_GFIN_FORN_SCORE SC, MEGA.CCS_TB_GFIN_FORN_SNAP S, MEGA.GLO_AGENTES G
         WHERE S.AGN_IN_CODIGO = SC.AGN_IN_CODIGO AND S.SNAP_DT = (SELECT MAX(SNAP_DT) FROM MEGA.CCS_TB_GFIN_FORN_SNAP)
           AND G.AGN_IN_CODIGO (+) = SC.AGN_IN_CODIGO
           AND S.CH_GRUPO = 'N' AND S.SALDO_TOTAL > 50000 AND SC.VL_COMPRAS_12M > 0 AND SC.QT_PAG_12M >= 5
         ORDER BY DBMS_RANDOM.VALUE
      ) WHERE ROWNUM = 1`);
    if (!rows.length) return { disponivel: false };
    const r = rows[0];
    const par = await megaQuery(`SELECT PARAM_ST_CHAVE, PARAM_RE_VALOR FROM MEGA.CCS_TB_GFIN_FORN_PARAM`);
    const parametros = {}; for (const p of par) parametros[p.PARAM_ST_CHAVE] = Number(p.PARAM_RE_VALOR);
    return {
      disponivel: true,
      fornecedor: { agn_id: num(r.AGN), nome: r.FORN || `Fornecedor ${r.AGN}`, score: num(r.SCORE), classe: r.CLASSE,
        componentes: { dependencia: num(r.C_DEPENDENCIA), exposicao: num(r.C_EXPOSICAO), comportamento: num(r.C_COMPORTAMENTO), condicoes: num(r.C_CONDICOES), cadastro: num(r.C_CADASTRO) } },
      dados: {
        saldo_total: num(r.SALDO_TOTAL), saldo_vencido: num(r.SALDO_VENCIDO), saldo_nr: num(r.SALDO_NR),
        pago_12m: num(r.VL_PAGO_12M), qt_pag_12m: num(r.QT_PAG_12M), atraso_medio: num(r.ATRASO_MEDIO_12M), pct_prazo: num(r.PCT_PRAZO_12M), share_pag: num(r.SHARE_12M),
        compras_12m: num(r.VL_COMPRAS_12M), media_alt: r.MEDIA_ALT != null ? num(r.MEDIA_ALT) : null, share_compras: num(r.SHARE_COMPRAS),
        juros_12m: num(r.VL_JUROS_12M), desc_12m: num(r.VL_DESC_12M), prazo_neg: r.PRAZO_NEG_MEDIO != null ? num(r.PRAZO_NEG_MEDIO) : null,
        status_cgc: r.CH_STATUS_CGC || '', dt_ult_atu_cad: r.DT_ATU || null, pct_nr: num(r.PCT_NR)
      },
      parametros
    };
  });

  // Parametros --------------------------------------------------------------
  app.get('/pagamentos/parametros', { preHandler: [app.authenticate, adminOnly] }, async () => {
    const rows = await megaQuery(`SELECT PARAM_ST_CHAVE, PARAM_RE_VALOR, PARAM_ST_DESCRICAO FROM MEGA.CCS_TB_GFIN_FORN_PARAM ORDER BY PARAM_ST_CHAVE`);
    return rows.map(r => ({ chave: r.PARAM_ST_CHAVE, valor: Number(r.PARAM_RE_VALOR), descricao: r.PARAM_ST_DESCRICAO || '' }));
  });
  app.put('/pagamentos/parametros', {
    preHandler: [app.authenticate, adminOnly],
    schema: { body: { type: 'object', required: ['parametros'], properties: { parametros: { type: 'array', items: {
      type: 'object', required: ['chave', 'valor'], properties: { chave: { type: 'string' }, valor: { type: 'number' } } } } } } }
  }, async (req) => {
    const cat = await megaQuery(`SELECT PARAM_ST_CHAVE FROM MEGA.CCS_TB_GFIN_FORN_PARAM`);
    const validas = new Set(cat.map(r => r.PARAM_ST_CHAVE));
    const ups = req.body.parametros.filter(p => validas.has(p.chave))
      .map(p => `  UPDATE MEGA.CCS_TB_GFIN_FORN_PARAM SET PARAM_RE_VALOR = ${Number(p.valor)} WHERE PARAM_ST_CHAVE = '${String(p.chave).replace(/'/g, "''")}';`);
    if (ups.length) await megaExec(`BEGIN\n${ups.join('\n')}\n  MEGA.CCS_P_GFIN_FORN_CALC;\n  COMMIT;\nEND;`);
    return { ok: true, atualizados: ups.length };
  });
}
